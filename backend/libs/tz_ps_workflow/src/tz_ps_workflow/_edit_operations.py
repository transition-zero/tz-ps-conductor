"""``tz_ps_workflow.edits`` publishes these types."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import TypeAlias

from tz_ps_workflow._blocks import Branch
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._node_ids import build_free_step_id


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


EditOperation: TypeAlias = AddNode | UpdateNode | MoveNode | DuplicateNode | RemoveNode


@dataclass(frozen=True)
class WorkflowSoFar:
    """The workflow as the operations before one left it. A node of ``graph`` that names no
    input holds no reference to what it reads yet."""

    graph: WorkflowGraph
    removed_ids: frozenset[str] = frozenset()

    def build_free_id(self, name: str, also_taken: Iterable[str] = ()) -> str:
        """An id for a new node called after ``name``, as the workflow editor builds one."""
        return build_free_step_id(self.graph, name, (*also_taken, *self.removed_ids))


BuildOperation: TypeAlias = Callable[[WorkflowSoFar], EditOperation]
"""For a caller whose operation depends on what the operations before it left."""
