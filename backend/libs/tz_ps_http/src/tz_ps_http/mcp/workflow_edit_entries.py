"""The operations ``edit_workflow`` takes, in the form's JSON. Their docstrings reach the
client in the tool's input schema."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import MISSING, BaseModel, ConfigDict, Field, JsonValue
from tz_ps_workflow import OnLimit
from tz_ps_workflow.edits import Readers

from tz_ps_http.workflow_forms import WorkflowCallNode, WorkflowStepNode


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
    """Without an ``id`` the node gets one built from the step's name."""

    model_config = ConfigDict(extra="forbid")
    id: str = ""


class AddedCall(WorkflowCallNode):
    """Without an ``id`` the node gets one built from the function's name."""

    model_config = ConfigDict(extra="forbid")
    id: str = ""


AddedNode = Annotated[AddedStep | AddedCall, Field(discriminator="kind")]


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


class ClearField(_Entry):
    field: Literal["input", "start", "function", "condition", "max_passes", "on_limit", "items"]


class ClearKeyword(_Entry):
    keyword: str


class ClearArgument(_Entry):
    argument: str


ClearEntry = ClearField | ClearKeyword | ClearArgument


class AddNodeEntry(_Entry):
    """Puts ``node`` at ``position``, the end of the workflow unless given."""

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


OperationEntry = Annotated[
    AddNodeEntry | UpdateNodeEntry | MoveNodeEntry | DuplicateNodeEntry | RemoveNodeEntry,
    Field(discriminator="op"),
]
