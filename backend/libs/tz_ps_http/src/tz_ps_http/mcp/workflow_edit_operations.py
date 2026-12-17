"""Turn the entries of ``edit_workflow`` into the operations of ``ProjectWorkflows.edit``.

A value is turned back by the type of what it goes to, which an earlier entry can have added
or changed, so an add and an update are built from the workflow as it stands at their turn."""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Final, assert_never

from pydantic import MISSING, JsonValue
from tz_ps_workflow.edits import (
    AddFinishCheck,
    AddFunction,
    AddNode,
    After,
    Before,
    Block,
    BuildOperation,
    DuplicateNode,
    EditOperation,
    End,
    FinishCheckField,
    FinishCheckId,
    FrameBlock,
    FunctionBlock,
    MoveFinishCheck,
    MoveNode,
    NodeSlot,
    Position,
    RemoveFinishCheck,
    RemoveFunction,
    RemoveNode,
    SetVariables,
    SlotField,
    Start,
    UpdateFinishCheck,
    UpdateFunction,
    UpdateNode,
    WorkflowBlock,
    WorkflowSoFar,
)
from tz_ps_workflow.graph import CallStep, Step, StepCall

from tz_ps_http.errors import InvalidWorkflowError
from tz_ps_http.mcp.workflow_edit_entries import (
    AddedCall,
    AddedCondition,
    AddedFinishedWhen,
    AddedForEach,
    AddedLoopUntil,
    AddedNode,
    AddedStep,
    AddFunctionEntry,
    AddNodeEntry,
    AfterEntry,
    BeforeEntry,
    BlockEntry,
    ClearArgument,
    ClearEntry,
    ClearField,
    ClearKeyword,
    DuplicateNodeEntry,
    EndEntry,
    FunctionBlockEntry,
    InputEntry,
    MoveNodeEntry,
    MoveTestEntry,
    NodeValues,
    OperationEntry,
    ParameterEntry,
    PositionEntry,
    RemoveFunctionEntry,
    RemoveNodeEntry,
    RemoveTestEntry,
    SetInputsEntry,
    StartEntry,
    TestEntry,
    UpdateFunctionEntry,
    UpdateNodeEntry,
    UpdateTestEntry,
)
from tz_ps_http.workflow_forms import (
    WorkflowConditionNode,
    WorkflowForEachNode,
    WorkflowFunction,
    WorkflowLoopUntilNode,
    WorkflowNode,
)
from tz_ps_http.workflow_replay import GraphReplay

# The names the workflow editor builds an id from.
_FRAME_NAMES: Final[Mapping[str, str]] = {
    "condition": "branch",
    "loop_until": "loop",
    "for_each": "each",
}


def build_operations(
    entries: Sequence[OperationEntry],
) -> Iterator[EditOperation | BuildOperation]:
    for index, entry in enumerate(entries):
        yield _build_operation(entry, f"operations.{index}")


def _build_operation(entry: OperationEntry, place: str) -> EditOperation | BuildOperation:
    match entry:
        case AddNodeEntry():
            return lambda so_far: _build_add(entry, so_far, place)
        case UpdateNodeEntry():
            return lambda so_far: _build_update(entry, so_far, place)
        case MoveNodeEntry():
            return MoveNode(entry.id, _build_position(entry.position), entry.readers)
        case DuplicateNodeEntry():
            position = None if entry.position is None else _build_position(entry.position)
            return DuplicateNode(entry.id, position, entry.readers)
        case RemoveNodeEntry():
            return RemoveNode(entry.id)
        case UpdateTestEntry():
            return lambda so_far: _build_test_update(entry, so_far, place)
        case MoveTestEntry():
            return MoveFinishCheck(_build_check_id(entry.test), _build_position(entry.position))
        case RemoveTestEntry():
            return RemoveFinishCheck(_build_check_id(entry.test))
        case SetInputsEntry():
            return lambda so_far: _build_inputs(entry, so_far, place)
        case AddFunctionEntry():
            return lambda so_far: _build_added_function(entry, so_far, place)
        case UpdateFunctionEntry():
            return lambda so_far: _build_function_update(entry, so_far, place)
        case RemoveFunctionEntry():
            return RemoveFunction(entry.name)
        case _:
            assert_never(entry)


def _build_inputs(entry: SetInputsEntry, so_far: WorkflowSoFar, place: str) -> SetVariables:
    replay = GraphReplay.build(so_far.graph, None, None)
    variables = replay.build_variables(so_far.graph.name, entry.inputs, f"{place}.inputs")
    return SetVariables(variables, _build_renamed_from(entry.inputs))


def _build_renamed_from(entries: Sequence[InputEntry | ParameterEntry]) -> dict[str, str]:
    return {entry.name: entry.renamed_from for entry in entries if entry.renamed_from is not None}


def _build_added_function(
    entry: AddFunctionEntry, so_far: WorkflowSoFar, place: str
) -> AddFunction:
    naming = _NodeNaming(so_far, set(_iterate_given_ids(entry.steps)))
    function = WorkflowFunction(
        name=entry.name,
        parameters=list(entry.parameters),
        steps=naming.build_nodes(entry.steps),
        result=entry.result,
    )
    replay = GraphReplay.build(so_far.graph, None, None)
    return AddFunction(entry.name, replay.build_function(function, place))


def _build_function_update(
    entry: UpdateFunctionEntry, so_far: WorkflowSoFar, place: str
) -> UpdateFunction:
    function = so_far.find_function_at(Start(FunctionBlock(entry.name)))
    replay = GraphReplay.build(so_far.graph, function, None)
    if entry.new_name is not None:
        replay.validate_function_name(entry.new_name, f"{place}.new_name")
    parameters = None
    if entry.parameters is not None:
        parameters = replay.build_parameters(entry.parameters, f"{place}.parameters")
    return UpdateFunction(
        entry.name,
        entry.new_name,
        parameters,
        _build_renamed_from(entry.parameters or []),
        None if entry.result is MISSING else replay.build_result(entry.result, f"{place}.result"),
    )


def _build_position(entry: PositionEntry) -> Position:
    match entry:
        case AfterEntry():
            return After(entry.after)
        case BeforeEntry():
            return Before(entry.before)
        case StartEntry():
            return Start(_build_block(entry.start))
        case EndEntry():
            return End(_build_block(entry.end))


def _build_block(entry: BlockEntry) -> Block:
    if isinstance(entry, str):
        return WorkflowBlock()
    if isinstance(entry, FunctionBlockEntry):
        return FunctionBlock(entry.function)
    return FrameBlock(entry.frame, entry.branch)


def _build_check_id(entry: TestEntry) -> FinishCheckId:
    return FinishCheckId(entry.loop, entry.index)


def _build_add(entry: AddNodeEntry, so_far: WorkflowSoFar, place: str) -> AddNode | AddFinishCheck:
    position = _build_position(entry.position)
    loop_id = so_far.find_loop_at(position)
    replay = GraphReplay.build(so_far.graph, so_far.find_function_at(position), loop_id)
    if isinstance(entry.node, AddedFinishedWhen):
        with _locate_refusal(loop_id):
            return AddFinishCheck(
                replay.build_value(entry.node.condition, None, f"{place}.node.condition"),
                replay.build_stop_value(entry.node.value, f"{place}.node.value"),
                position,
            )
    above = so_far.find_input_at(position)
    node = _NodeNaming(so_far, set(_iterate_given_ids([entry.node]))).build_node(entry.node)
    return AddNode(replay.build_node(node, f"{place}.node", above), position, entry.readers)


def _iterate_given_ids(nodes: Sequence[AddedNode]) -> Iterator[str]:
    for node in nodes:
        if isinstance(node, AddedFinishedWhen):
            continue
        yield node.id
        yield from _iterate_given_ids(_list_inner_nodes(node))


def _list_inner_nodes(node: AddedNode) -> list[AddedNode]:
    match node:
        case AddedCondition():
            return [*node.then, *node.otherwise]
        case AddedLoopUntil() | AddedForEach():
            return node.body
        case _:
            return []


@dataclass(frozen=True)
class _NodeNaming:
    """Gives each added node that has no id one that no other node holds. ``_taken`` holds the
    ids of the nodes added with it."""

    _so_far: WorkflowSoFar
    _taken: set[str]

    def build_node(self, node: AddedNode) -> WorkflowNode:
        match node:
            case AddedStep():
                return node.model_copy(update={"id": self._build_id(node.id, node.step)})
            case AddedCall():
                return node.model_copy(update={"id": self._build_id(node.id, node.function)})
            case AddedFinishedWhen():
                return node
            case AddedCondition():
                return WorkflowConditionNode(
                    kind=node.kind,
                    id=self._build_id(node.id, _FRAME_NAMES[node.kind]),
                    condition=node.condition,
                    then=self.build_nodes(node.then),
                    otherwise=self.build_nodes(node.otherwise),
                )
            case AddedLoopUntil():
                return WorkflowLoopUntilNode(
                    kind=node.kind,
                    id=self._build_id(node.id, _FRAME_NAMES[node.kind]),
                    max_passes=node.max_passes,
                    on_limit=node.on_limit,
                    body=self.build_nodes(node.body),
                )
            case AddedForEach():
                return WorkflowForEachNode(
                    kind=node.kind,
                    id=self._build_id(node.id, _FRAME_NAMES[node.kind]),
                    start=node.start,
                    items=node.items,
                    body=self.build_nodes(node.body),
                )

    def build_nodes(self, nodes: Sequence[AddedNode]) -> list[WorkflowNode]:
        return [self.build_node(node) for node in nodes]

    def _build_id(self, given: str, name: str) -> str:
        if given:
            return given
        built = self._so_far.build_free_id(name, self._taken)
        self._taken.add(built)
        return built


def _build_test_update(
    entry: UpdateTestEntry, so_far: WorkflowSoFar, place: str
) -> UpdateFinishCheck:
    loop_id, values = entry.test.loop, dict[FinishCheckField, object]()
    replay = GraphReplay.build(so_far.graph, so_far.find_function_around(loop_id), loop_id)
    with _locate_refusal(loop_id):
        if entry.set.condition is not MISSING:
            values[FinishCheckField.CONDITION] = replay.build_value(
                entry.set.condition, None, f"{place}.set.condition"
            )
        if entry.set.value is not MISSING:
            values[FinishCheckField.VALUE] = replay.build_stop_value(
                entry.set.value, f"{place}.set.value"
            )
    return UpdateFinishCheck(_build_check_id(entry.test), values)


@contextmanager
def _locate_refusal(step_id: str | None) -> Iterator[None]:
    try:
        yield
    except InvalidWorkflowError as refusal:
        refusal.step_id = refusal.step_id or step_id
        raise


def _build_update(entry: UpdateNodeEntry, so_far: WorkflowSoFar, place: str) -> UpdateNode:
    step = so_far.get_step(entry.id)
    replay = GraphReplay.build(
        so_far.graph, so_far.find_function_around(entry.id), so_far.find_loop_around(entry.id)
    )
    with _locate_refusal(entry.id):
        values = dict(_iterate_values(entry.set, step, replay, f"{place}.set"))
    return UpdateNode(
        entry.id, values, tuple(_build_cleared(held) for held in entry.clear), entry.new_id
    )


def _iterate_values(
    given: NodeValues, step: Step, replay: GraphReplay, place: str
) -> Iterator[tuple[NodeSlot, object]]:
    if given.input is not MISSING:
        yield NodeSlot(SlotField.INPUT), _build_input(given.input, step, replay, f"{place}.input")
    if given.function is not MISSING:
        yield NodeSlot(SlotField.FUNCTION), given.function
    yield from _iterate_named_values(given, step, replay, place)
    for field, value, annotation in (
        (SlotField.CONDITION, given.condition, None),
        (SlotField.MAX_PASSES, given.max_passes, int),
        (SlotField.START, given.start, None),
        (SlotField.ITEMS, given.items, None),
    ):
        if value is not MISSING:
            yield NodeSlot(field), replay.build_value(value, annotation, f"{place}.{field}")
    if given.on_limit is not MISSING:
        yield NodeSlot(SlotField.ON_LIMIT), given.on_limit


def _build_input(given: JsonValue, step: Step, replay: GraphReplay, place: str) -> object:
    if isinstance(step, StepCall):
        return replay.build_step_input(step.function, given, place)
    return replay.build_value(given, None, place)


def _iterate_named_values(
    given: NodeValues, step: Step, replay: GraphReplay, place: str
) -> Iterator[tuple[NodeSlot, object]]:
    keywords = {} if given.keywords is MISSING else given.keywords
    for name, value in keywords.items():
        held: object = value
        if isinstance(step, StepCall):
            held = replay.build_step_keyword(step, name, value, f"{place}.keywords.{name}")
        yield NodeSlot(SlotField.KEYWORD, name), held
    arguments = {} if given.arguments is MISSING else given.arguments
    function_name = step.function_name if isinstance(step, CallStep) else ""
    if given.function is not MISSING:
        function_name = given.function
    for name, value in arguments.items():
        held = replay.build_call_argument(function_name, name, value, f"{place}.arguments.{name}")
        yield NodeSlot(SlotField.ARGUMENT, name), held


def _build_cleared(entry: ClearEntry) -> NodeSlot:
    match entry:
        case ClearField():
            return NodeSlot(SlotField(entry.field))
        case ClearKeyword():
            return NodeSlot(SlotField.KEYWORD, entry.keyword)
        case ClearArgument():
            return NodeSlot(SlotField.ARGUMENT, entry.argument)
