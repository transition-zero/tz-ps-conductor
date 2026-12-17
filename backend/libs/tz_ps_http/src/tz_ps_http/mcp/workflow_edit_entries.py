"""The operations ``edit_workflow`` takes, in the form's JSON. Their docstrings reach the
client in the tool's input schema."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Literal, cast

from pydantic import MISSING, BaseModel, ConfigDict, Discriminator, Field, JsonValue, Tag
from tz_ps_workflow import OnLimit
from tz_ps_workflow.edits import Readers

from tz_ps_http.workflow_forms import (
    WorkflowCallNode,
    WorkflowFinishedWhenNode,
    WorkflowFunctionParameter,
    WorkflowStepNode,
    WorkflowVariable,
)


class _Entry(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FunctionBlockEntry(_Entry):
    function: str


class FrameBlockEntry(_Entry):
    """``branch`` is ``body`` in a loop, and ``then`` or ``otherwise`` in an If."""

    frame: str
    branch: Literal["body", "then", "otherwise"]


BlockEntry = Literal["workflow"] | FunctionBlockEntry | FrameBlockEntry


class AfterEntry(_Entry):
    after: str


class BeforeEntry(_Entry):
    before: str


class StartEntry(_Entry):
    start: BlockEntry


class EndEntry(_Entry):
    end: BlockEntry


PositionEntry = AfterEntry | BeforeEntry | StartEntry | EndEntry


class AddedStep(WorkflowStepNode):
    """Without an ``id`` the node gets one built from the step's name. Give an ``id`` to a node
    that another node reads by name."""

    model_config = ConfigDict(extra="forbid")
    id: str = ""


class AddedCall(WorkflowCallNode):
    """Without an ``id`` the node gets one built from the function's name. Give an ``id`` to a
    node that another node reads by name."""

    model_config = ConfigDict(extra="forbid")
    id: str = ""


class AddedCondition(_Entry):
    """Without an ``id`` the node, and each node in it, gets one built from its name. Give an
    ``id`` to a node that another node reads by name."""

    kind: Literal["condition"]
    id: str = ""
    condition: JsonValue
    then: list[AddedNode]
    otherwise: list[AddedNode]


class AddedLoopUntil(_Entry):
    """``body`` holds one ``finished_when`` node among its steps, by the end of the edit."""

    kind: Literal["loop_until"]
    id: str = ""
    max_passes: JsonValue
    on_limit: OnLimit
    body: list[AddedNode]


class AddedForEach(_Entry):
    """Without a ``start`` the first pass reads the node above the loop."""

    kind: Literal["for_each"]
    id: str = ""
    start: JsonValue | MISSING = MISSING
    items: JsonValue
    body: list[AddedNode]


class AddedFinishedWhen(WorkflowFinishedWhenNode):
    """A finished-when test, which stands only in the body of a loop until and has no id."""

    model_config = ConfigDict(extra="forbid")


AddedNode = Annotated[
    AddedStep | AddedCall | AddedCondition | AddedLoopUntil | AddedForEach | AddedFinishedWhen,
    Field(discriminator="kind"),
]


class TestEntry(_Entry):
    """``index`` counts the finished-when tests of ``loop`` from 0, as the operations before
    this one left them."""

    loop: str
    index: Annotated[int, Field(ge=0)]


class NodeValues(_Entry):
    """The fields to write, as the form writes them. ``keywords`` and ``arguments`` replace
    each key they name and keep the others; null is a value, so use ``clear`` to leave a
    field out."""

    input: JsonValue | MISSING = MISSING
    keywords: dict[str, JsonValue] | MISSING = MISSING
    function: str | MISSING = MISSING
    arguments: dict[str, JsonValue] | MISSING = MISSING
    condition: JsonValue | MISSING = MISSING
    max_passes: JsonValue | MISSING = MISSING
    on_limit: OnLimit | MISSING = MISSING
    start: JsonValue | MISSING = MISSING
    items: JsonValue | MISSING = MISSING


class TestValues(_Entry):
    condition: JsonValue | MISSING = MISSING
    value: JsonValue | MISSING = MISSING


class ClearField(_Entry):
    field: Literal["input", "start", "function", "condition", "max_passes", "on_limit", "items"]


class ClearKeyword(_Entry):
    keyword: str


class ClearArgument(_Entry):
    argument: str


ClearEntry = ClearField | ClearKeyword | ClearArgument


class AddNodeEntry(_Entry):
    """Puts ``node`` at ``position``, the end of the workflow unless given. A finished-when
    test needs a position in the body of a loop until. Give an ``id`` to any node that another
    node reads by name, because a built id can differ from the name you expect. To replace a
    test, remove the old one first."""

    op: Literal["add_node"]
    node: AddedNode
    position: PositionEntry = EndEntry(end="workflow")
    readers: Readers = Readers.FOLLOW


class UpdateNodeEntry(_Entry):
    """``clear`` leaves fields out again, and ``new_id`` renames the node in every read."""

    op: Literal["update_node"]
    id: str
    set: NodeValues = NodeValues()
    clear: list[ClearEntry] = []
    new_id: str | None = None


class MoveNodeEntry(_Entry):
    op: Literal["move_node"]
    id: str
    position: PositionEntry
    readers: Readers = Readers.FOLLOW


class DuplicateNodeEntry(_Entry):
    """The copy goes after the original unless ``position`` is given, and reads what the
    original reads. A copied loop until starts from what stands above the copy, and a copied
    If's empty branch gives that out."""

    op: Literal["duplicate_node"]
    id: str
    position: PositionEntry | None = None
    readers: Readers = Readers.FOLLOW


class RemoveNodeEntry(_Entry):
    """A frame goes with every node it holds."""

    op: Literal["remove_node"]
    id: str


class UpdateTestEntry(_Entry):
    op: Literal["update_node"]
    test: TestEntry
    set: TestValues = TestValues()


class MoveTestEntry(_Entry):
    op: Literal["move_node"]
    test: TestEntry
    position: PositionEntry


class RemoveTestEntry(_Entry):
    op: Literal["remove_node"]
    test: TestEntry


class InputEntry(WorkflowVariable):
    """``renamed_from`` is the name the input had before this operation; send it to rename an
    input in every read, because an input of a new name is a new one."""

    model_config = ConfigDict(extra="forbid")
    renamed_from: str | None = None


class ParameterEntry(WorkflowFunctionParameter):
    """``renamed_from`` is the name the parameter had before this operation; send it to rename
    a parameter in every read and every call."""

    model_config = ConfigDict(extra="forbid")
    renamed_from: str | None = None


class SetInputsEntry(_Entry):
    """``inputs`` is the whole list: an input it leaves out is removed. Those with no default
    are put first."""

    op: Literal["set_inputs"]
    inputs: list[InputEntry]


class AddedParameter(WorkflowFunctionParameter):
    model_config = ConfigDict(extra="forbid")


class AddFunctionEntry(_Entry):
    """The shape of a function of the form, where a node without an ``id`` gets one built. Give
    an ``id`` to a node that another node, or ``result``, reads by name."""

    op: Literal["add_function"]
    name: str
    parameters: list[AddedParameter]
    steps: list[AddedNode] = []
    result: JsonValue


class UpdateFunctionEntry(_Entry):
    """``new_name`` renames the function in every call. ``parameters`` is the whole list, in
    order, and a parameter it leaves out goes from each call too, with what the call gave it.
    ``result`` is what the function gives back; the node operations edit its steps."""

    op: Literal["update_function"]
    name: str
    new_name: str | None = None
    parameters: list[ParameterEntry] | None = None
    result: JsonValue | MISSING = MISSING


class RemoveFunctionEntry(_Entry):
    """A function goes with its steps, once no call uses it."""

    op: Literal["remove_function"]
    name: str


_TEST_OPERATIONS = ("update_node", "move_node", "remove_node")
_OPERATIONS = (
    "add_node",
    *_TEST_OPERATIONS,
    "duplicate_node",
    "set_inputs",
    "add_function",
    "update_function",
    "remove_function",
)


def _find_operation_tag(entry: object) -> str | None:
    """One ``op`` takes a node by ``id`` or a finished-when test by ``test``."""
    held = dict(entry) if isinstance(entry, Mapping | _Entry) else {}
    op = held.get("op")
    if op not in _OPERATIONS:
        return None
    return f"{op}:test" if "test" in held and op in _TEST_OPERATIONS else cast(str, op)


OperationEntry = Annotated[
    Annotated[AddNodeEntry, Tag("add_node")]
    | Annotated[UpdateNodeEntry, Tag("update_node")]
    | Annotated[MoveNodeEntry, Tag("move_node")]
    | Annotated[DuplicateNodeEntry, Tag("duplicate_node")]
    | Annotated[RemoveNodeEntry, Tag("remove_node")]
    | Annotated[UpdateTestEntry, Tag("update_node:test")]
    | Annotated[MoveTestEntry, Tag("move_node:test")]
    | Annotated[RemoveTestEntry, Tag("remove_node:test")]
    | Annotated[SetInputsEntry, Tag("set_inputs")]
    | Annotated[AddFunctionEntry, Tag("add_function")]
    | Annotated[UpdateFunctionEntry, Tag("update_function")]
    | Annotated[RemoveFunctionEntry, Tag("remove_function")],
    Discriminator(
        _find_operation_tag,
        custom_error_type="unknown_operation",
        custom_error_message=(
            "'op' is one of 'add_node', 'update_node', 'move_node', 'duplicate_node', "
            "'remove_node', 'set_inputs', 'add_function', 'update_function' and "
            "'remove_function'"
        ),
    ),
]
