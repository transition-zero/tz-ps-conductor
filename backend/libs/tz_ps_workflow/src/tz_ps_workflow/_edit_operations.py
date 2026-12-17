"""``tz_ps_workflow.edits`` publishes these types."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import TypeAlias

from tz_ps_workflow._blocks import Branch
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._functions import FunctionBody
from tz_ps_workflow._graph import Variable
from tz_ps_workflow._references import Reference


class SlotField(StrEnum):
    INPUT = "input"
    KEYWORD = "keyword"
    ARGUMENT = "argument"
    STEP = "step"
    FUNCTION = "function"
    CONDITION = "condition"
    MAX_PASSES = "max_passes"
    ON_LIMIT = "on_limit"
    START = "start"
    ITEMS = "items"
    # What an If's branch gives out, a loop's body passes on, and a function gives back.
    BRANCH = "branch"
    CARRY = "carry"
    RESULT = "result"
    TEST = "test"


@dataclass(frozen=True)
class NodeSlot:
    """One place of a node that holds a value or reads one. ``key`` names the keyword, the
    argument, the branch, or the part of the test that ``index`` counts among its loop's."""

    field: SlotField
    key: str | None = None
    index: int | None = None


class FinishCheckField(StrEnum):
    CONDITION = "condition"
    VALUE = "value"


@dataclass(frozen=True)
class FinishCheckId:
    """``index`` counts the finished-when tests of one loop from 0, as the operations before
    left them. Only a loop with exactly one can be stored, but an edit can leave it with none or
    several between two operations. To replace a test, remove the old one first: a new one above
    it takes its index."""

    loop_id: str
    index: int


class Readers(StrEnum):
    """What a node below a new node reads when it names no input: the new node, or, pinned,
    what it read before."""

    FOLLOW = "follow"
    KEEP = "keep"


@dataclass(frozen=True)
class WorkflowBlock:
    pass


@dataclass(frozen=True)
class FunctionBlock:
    name: str


@dataclass(frozen=True)
class FrameBlock:
    """``branch`` is ``body`` in a loop, and ``then`` or ``otherwise`` in an If."""

    frame_id: str
    branch: str


Block: TypeAlias = WorkflowBlock | FunctionBlock | FrameBlock


@dataclass(frozen=True)
class After:
    step_id: str


@dataclass(frozen=True)
class Before:
    step_id: str


@dataclass(frozen=True)
class Start:
    block: Block


@dataclass(frozen=True)
class End:
    block: Block


Position: TypeAlias = After | Before | Start | End


@dataclass(frozen=True)
class AddNode:
    """``node`` holds the one node to add. A node that names no input reads what stands above
    it in the workflow."""

    node: Branch
    position: Position = End(WorkflowBlock())
    readers: Readers = Readers.FOLLOW


@dataclass(frozen=True)
class UpdateNode:
    """``set`` replaces the value of each slot it names and leaves every other slot, and
    ``clear`` leaves a slot unset: an input then reads by position, and a keyword or an
    argument takes its parameter's default."""

    step_id: str
    set: Mapping[NodeSlot, object] = field(default_factory=dict)
    clear: tuple[NodeSlot, ...] = ()
    new_id: str | None = None


@dataclass(frozen=True)
class MoveNode:
    """The node reads what stands above its new place when it names no input. A move to the
    place it has changes no order, and states that, and that the node below reads it."""

    step_id: str
    position: Position
    readers: Readers = Readers.FOLLOW


@dataclass(frozen=True)
class DuplicateNode:
    """With no ``position`` the copy goes after the original. Where the original reads by
    position, the copy reads what flows into the original, by name; a loop until has no input
    to name it in, so its copy starts from what stands above the copy."""

    step_id: str
    position: Position | None = None
    readers: Readers = Readers.FOLLOW


@dataclass(frozen=True)
class RemoveNode:
    """A frame goes with every node it holds."""

    step_id: str


@dataclass(frozen=True)
class AddFinishCheck:
    """``position`` is in the body of a loop until, beside one of its steps or at either end."""

    condition: Condition | Reference
    value: object
    position: Position


@dataclass(frozen=True)
class UpdateFinishCheck:
    check: FinishCheckId
    set: Mapping[FinishCheckField, object]


@dataclass(frozen=True)
class MoveFinishCheck:
    check: FinishCheckId
    position: Position


@dataclass(frozen=True)
class RemoveFinishCheck:
    check: FinishCheckId


FinishCheckOperation: TypeAlias = (
    AddFinishCheck | UpdateFinishCheck | MoveFinishCheck | RemoveFinishCheck
)


@dataclass(frozen=True)
class SetVariables:
    """``variables`` is the whole list, so a variable it leaves out is removed. Those with no
    default go first, and each part keeps its order. ``renamed_from`` holds the old name of
    each variable that has a new one, by the new one."""

    variables: tuple[Variable, ...]
    renamed_from: Mapping[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class AddFunction:
    name: str
    body: FunctionBody


@dataclass(frozen=True)
class UpdateFunction:
    """``parameters`` is the whole list, in the order a call takes them, and ``renamed_from``
    is as in ``SetVariables``. A parameter that goes takes what each call gave it."""

    name: str
    new_name: str | None = None
    parameters: tuple[Variable, ...] | None = None
    renamed_from: Mapping[str, str] = field(default_factory=dict)
    result: Reference | None = None


@dataclass(frozen=True)
class RemoveFunction:
    """A function goes with every node it holds, and only when no call uses it."""

    name: str


DefinitionOperation: TypeAlias = SetVariables | AddFunction | UpdateFunction | RemoveFunction

EditOperation: TypeAlias = (
    AddNode
    | UpdateNode
    | MoveNode
    | DuplicateNode
    | RemoveNode
    | FinishCheckOperation
    | DefinitionOperation
)
