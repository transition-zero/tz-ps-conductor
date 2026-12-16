"""Change the finished-when tests that the loops of an open graph hold."""

from __future__ import annotations

from collections.abc import Collection
from dataclasses import dataclass
from typing import TypeAlias, assert_never, cast

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._edit_operations import (
    AddFinishCheck,
    FinishCheckField,
    FinishCheckId,
    FinishCheckOperation,
    FrameBlock,
    MoveFinishCheck,
    Position,
    RemoveFinishCheck,
    UpdateFinishCheck,
)
from tz_ps_workflow._graph import FinishCheck, LoopStep, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._graph_blocks import (
    BODY,
    Items,
    Place,
    build_graph_with_block,
    get_position_place,
    get_step,
    read_blocks,
)
from tz_ps_workflow._loop_steps import build_finish_check
from tz_ps_workflow._references import Reference
from tz_ps_workflow._source_text import build_kind_text
from tz_ps_workflow.errors import NodeNotFoundError, NodePositionError, locate_refusal


@dataclass(eq=False)
class NewFinishCheck:
    """One test that an edit added. It has no id, so this object stands for it while other
    operations move it. ``came_in`` is the loop that an operation added with the test in it,
    or None for a test added alone."""

    came_in: str | None = None


@dataclass(eq=False)
class StoredFinishCheck:
    """One test that the workflow held before the edit, wherever other operations put it.
    ``origin`` is where it stood, under the id that its loop has now."""

    origin: FinishCheckId
    is_named: bool = False
    """Whether an operation updated or moved it."""


_Mark: TypeAlias = NewFinishCheck | StoredFinishCheck


@dataclass(frozen=True)
class MovedFinishCheck:
    was: FinishCheckId
    now: FinishCheckId


class FinishCheckEditor:
    """``_marks`` holds what stands for each test of a loop, in order."""

    def __init__(self, graph: WorkflowGraph) -> None:
        self._marks: dict[str, list[_Mark]] = {
            loop.step_id: [
                StoredFinishCheck(FinishCheckId(loop.step_id, index))
                for index in range(len(loop.finish_checks))
            ]
            for loop in iterate_graph_steps(graph)
            if isinstance(loop, LoopStep)
        }

    def build_graph(
        self, graph: WorkflowGraph, operation: FinishCheckOperation, new: NewFinishCheck
    ) -> WorkflowGraph:
        """``new`` stands for the test that an ``AddFinishCheck`` adds."""
        match operation:
            case AddFinishCheck():
                place = _get_new_place(graph, operation.position)
                with locate_refusal(_get_loop_id(place)):
                    check = build_finish_check(operation.condition, operation.value)
                return self._build_with_check(graph, place, check, new)
            case UpdateFinishCheck():
                updated = _build_with_values(graph, operation)
                _set_named(self._marks[operation.check.loop_id][operation.check.index])
                return updated
            case MoveFinishCheck():
                place = _get_check_place(graph, operation.check)
                check = cast(FinishCheck, read_blocks(graph)[place.block][place.index])
                graph, mark = self._build_without_check(graph, operation.check, place)
                _set_named(mark)
                target = _get_new_place(graph, operation.position)
                return self._build_with_check(graph, target, check, mark)
            case RemoveFinishCheck():
                place = _get_check_place(graph, operation.check)
                return self._build_without_check(graph, operation.check, place)[0]
            case _:
                assert_never(operation)

    def record_loop(self, loop: LoopStep) -> list[NewFinishCheck]:
        """Called once an operation put the loop in. Answers what stands for each test that
        came in it."""
        came = [NewFinishCheck(loop.step_id) for _ in loop.finish_checks]
        self._marks[loop.step_id] = list(came)
        return came

    def record_rename(self, old_id: str, new_id: str) -> None:
        if old_id in self._marks:
            self._marks[new_id] = self._marks.pop(old_id)
        for mark in [mark for marks in self._marks.values() for mark in marks]:
            if isinstance(mark, StoredFinishCheck):
                if mark.origin.loop_id == old_id:
                    mark.origin = FinishCheckId(new_id, mark.origin.index)
            elif mark.came_in == old_id:
                mark.came_in = new_id

    def find_id(self, new: NewFinishCheck, step_ids: Collection[str]) -> FinishCheckId | None:
        """None where the test, or the loop that held it, is no longer among ``step_ids``, and
        for a test still in the loop it came in, whose id stands for it."""
        return next(
            (
                FinishCheckId(loop_id, marks.index(new))
                for loop_id, marks in self._marks.items()
                if new in marks and loop_id in step_ids and loop_id != new.came_in
            ),
            None,
        )

    def list_moved(self, step_ids: Collection[str]) -> list[MovedFinishCheck]:
        """Each test of the stored workflow that now stands in another loop."""
        return [
            MovedFinishCheck(mark.origin, FinishCheckId(loop_id, index))
            for loop_id, marks in self._marks.items()
            if loop_id in step_ids
            for index, mark in enumerate(marks)
            if isinstance(mark, StoredFinishCheck) and mark.origin.loop_id != loop_id
        ]

    def list_unnamed(self, step_ids: Collection[str]) -> list[FinishCheckId]:
        """Each test of the stored workflow that stands where it did, and that no operation
        named."""
        return [
            mark.origin
            for loop_id, marks in self._marks.items()
            if loop_id in step_ids
            for index, mark in enumerate(marks)
            if isinstance(mark, StoredFinishCheck)
            and not mark.is_named
            and mark.origin == FinishCheckId(loop_id, index)
        ]

    def _build_with_check(
        self, graph: WorkflowGraph, place: Place, check: FinishCheck, mark: _Mark
    ) -> WorkflowGraph:
        items = read_blocks(graph)[place.block]
        index = sum(isinstance(item, FinishCheck) for item in items[: place.index])
        self._marks[_get_loop_id(place)].insert(index, mark)
        return build_graph_with_block(
            graph, place.block, (*items[: place.index], check, *items[place.index :])
        )

    def _build_without_check(
        self, graph: WorkflowGraph, check: FinishCheckId, place: Place
    ) -> tuple[WorkflowGraph, _Mark]:
        mark = self._marks[check.loop_id].pop(check.index)
        items = read_blocks(graph)[place.block]
        left = (*items[: place.index], *items[place.index + 1 :])
        return build_graph_with_block(graph, place.block, left), mark


def _set_named(mark: _Mark) -> None:
    if isinstance(mark, StoredFinishCheck):
        mark.is_named = True


def _build_with_values(graph: WorkflowGraph, operation: UpdateFinishCheck) -> WorkflowGraph:
    place = _get_check_place(graph, operation.check)
    items: Items = read_blocks(graph)[place.block]
    held = cast(FinishCheck, items[place.index])
    condition = operation.set.get(FinishCheckField.CONDITION, held.condition)
    value = operation.set.get(FinishCheckField.VALUE, held.value)
    with locate_refusal(operation.check.loop_id):
        check = build_finish_check(cast("Condition | Reference", condition), value)
    return build_graph_with_block(
        graph, place.block, (*items[: place.index], check, *items[place.index + 1 :])
    )


def _get_check_place(graph: WorkflowGraph, check: FinishCheckId) -> Place:
    loop = get_step(graph, check.loop_id)
    if not isinstance(loop, LoopStep):
        raise NodePositionError(
            f"the node {check.loop_id!r} is a {build_kind_text(loop)}, and only a loop until "
            "holds finished-when tests"
        )
    held = [index for index, item in enumerate(loop.body) if isinstance(item, FinishCheck)]
    if not 0 <= check.index < len(held):
        raise NodeNotFoundError(
            f"the loop until {check.loop_id!r} has no test {check.index}; it holds {len(held)}, "
            "and their indexes start at 0"
        )
    return Place(FrameBlock(check.loop_id, BODY), held[check.index])


def _get_new_place(graph: WorkflowGraph, position: Position) -> Place:
    place = get_position_place(graph, position)
    if not isinstance(place.block, FrameBlock):
        raise _build_position_refusal("no loop")
    frame = get_step(graph, place.block.frame_id)
    if not isinstance(frame, LoopStep):
        raise _build_position_refusal(
            f"the {place.block.branch} of the {build_kind_text(frame)} {frame.step_id!r}"
        )
    return place


def _build_position_refusal(found: str) -> NodePositionError:
    return NodePositionError(
        f"a finished-when test stands in the body of a loop until, and this position is in "
        f"{found}; name a step of the body, or "
        '{"end": {"frame": "<loop id>", "branch": "body"}}'
    )


def _get_loop_id(place: Place) -> str:
    return cast(FrameBlock, place.block).frame_id
