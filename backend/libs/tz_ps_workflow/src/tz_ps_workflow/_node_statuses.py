from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import Final

from tz_ps_models import StepRecord, StepStatus, WorkflowRunStatus

from tz_ps_workflow._graph import (
    ConditionStep,
    FinishCheck,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._step_keys import build_pass_key, find_pass_number


class NodeStatus(StrEnum):
    """Holds the value of each ``StepStatus``, so a row's status is a node status too."""

    NOT_STARTED = "not_started"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    INFEASIBLE = "infeasible"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"
    SKIPPED = "skipped"


@dataclass(frozen=True)
class NodeState:
    """``passes`` holds the pass of each loop around the node, the outer loop first.
    ``detail`` holds the reason of a failed or infeasible node."""

    step_key: str
    step_id: str
    passes: tuple[int, ...]
    status: NodeStatus
    detail: str | None = None


def list_node_statuses(
    graph: WorkflowGraph, step_records: Iterable[StepRecord], run_status: WorkflowRunStatus
) -> list[NodeState]:
    """One state for each step, loop and condition, for each pass of the loops around it, in
    the order of the graph. A loop with no pass gives its body for pass 1. A node with a row
    answers the status of the row. A node with no row answers ``skipped`` when the run did not
    take its path, and ``not_started`` in all other cases. A condition has no row, and answers
    ``succeeded`` when the rows show that the run went through it. The engine writes some rows
    late, so the answer shows only what the rows show."""
    walk = _Walk({record.step_key: record for record in step_records})
    is_passed = run_status is WorkflowRunStatus.SUCCEEDED
    return list(walk.iterate_block(graph.steps, _TOP, is_passed))


@dataclass(frozen=True)
class _Place:
    """Where a block of steps runs: the key of its pass, the pass numbers, and whether the
    block is in a path that the run did not take."""

    pass_key: str
    passes: tuple[int, ...]
    is_skipped: bool

    @property
    def unrecorded_status(self) -> NodeStatus:
        return NodeStatus.SKIPPED if self.is_skipped else NodeStatus.NOT_STARTED

    def build_step_key(self, step_id: str) -> str:
        return f"{self.pass_key}{step_id}"

    def build_pass_place(self, loop_key: str, pass_number: int) -> _Place:
        passes = (*self.passes, pass_number)
        return replace(self, pass_key=build_pass_key(loop_key, pass_number), passes=passes)

    def build_skipped_place(self) -> _Place:
        return replace(self, is_skipped=True)


_TOP: Final = _Place(pass_key="", passes=(), is_skipped=False)


@dataclass(frozen=True)
class _Path:
    steps: tuple[Step, ...]
    holds_row: bool


class _Walk:
    def __init__(self, records: Mapping[str, StepRecord]) -> None:
        self._records = records

    def iterate_block(
        self, steps: Sequence[Step], place: _Place, is_passed: bool
    ) -> Iterator[NodeState]:
        """``is_passed`` says that the run went past the end of the block."""
        flags = self._list_passed_flags(steps, place, is_passed)
        for step, is_step_passed in zip(steps, flags, strict=True):
            yield from self._iterate_step(step, place, is_step_passed)

    def _list_passed_flags(
        self, steps: Sequence[Step], place: _Place, is_passed: bool
    ) -> list[bool]:
        """A row of a later step shows that the run went past each step before it."""
        flags: list[bool] = []
        for step in reversed(steps):
            flags.append(is_passed)
            is_passed = is_passed or self._has_row(step, place)
        return flags[::-1]

    def _iterate_step(self, step: Step, place: _Place, is_passed: bool) -> Iterator[NodeState]:
        match step:
            case StepCall():
                yield self._build_state(step.step_id, place, place.unrecorded_status)
            case LoopStep():
                yield from self._iterate_loop(step, place, is_passed)
            case ConditionStep():
                yield from self._iterate_condition(step, place, is_passed)

    def _iterate_loop(self, loop: LoopStep, place: _Place, is_passed: bool) -> Iterator[NodeState]:
        state = self._build_state(loop.step_id, place, place.unrecorded_status)
        yield state
        *earlier, last = self._list_pass_places(state.step_key, place)
        for pass_place in earlier:
            yield from self.iterate_block(loop.steps, pass_place, is_passed=True)
        if state.status is NodeStatus.SUCCEEDED:
            yield from self._iterate_finished_pass(loop, last)
        else:
            yield from self.iterate_block(loop.steps, last, is_passed)

    def _list_pass_places(self, loop_key: str, place: _Place) -> list[_Place]:
        """Pass 1 when no row has a pass yet, so a loop that has not started gives its body."""
        last_pass = max(self._list_pass_numbers(loop_key), default=1)
        return [place.build_pass_place(loop_key, number) for number in range(1, last_pass + 1)]

    def _iterate_finished_pass(self, loop: LoopStep, place: _Place) -> Iterator[NodeState]:
        """The "finished when" test ended the loop in this pass, so no step after it ran."""
        before, after = _build_blocks_around_finish_check(loop.body)
        yield from self.iterate_block(before, place, is_passed=True)
        yield from self.iterate_block(after, place.build_skipped_place(), is_passed=True)

    def _iterate_condition(
        self, condition: ConditionStep, place: _Place, is_passed: bool
    ) -> Iterator[NodeState]:
        then = _Path(condition.then, self._holds_row(condition.then, place))
        otherwise = _Path(condition.otherwise, self._holds_row(condition.otherwise, place))
        is_chosen = then.holds_row or otherwise.holds_row or is_passed
        yield self._build_state(condition.step_id, place, _find_condition_status(place, is_chosen))
        for path, other in ((then, otherwise), (otherwise, then)):
            path_place = (
                place.build_skipped_place() if _is_skipped(path, other, is_passed) else place
            )
            yield from self.iterate_block(path.steps, path_place, is_passed)

    def _build_state(self, step_id: str, place: _Place, unrecorded: NodeStatus) -> NodeState:
        step_key = place.build_step_key(step_id)
        record = self._records.get(step_key)
        if record is None:
            return NodeState(step_key, step_id, place.passes, unrecorded)
        status = NodeStatus(record.status.value)
        return NodeState(step_key, step_id, place.passes, status, _find_detail(record))

    def _list_pass_numbers(self, loop_key: str) -> list[int]:
        numbers = (find_pass_number(step_key, loop_key) for step_key in self._records)
        return [number for number in numbers if number is not None]

    def _has_row(self, step: Step, place: _Place) -> bool:
        """A condition writes no row, so a row in one of its paths stands for it."""
        if isinstance(step, ConditionStep):
            return self._holds_row((*step.then, *step.otherwise), place)
        return place.build_step_key(step.step_id) in self._records

    def _holds_row(self, steps: Iterable[Step], place: _Place) -> bool:
        return any(self._has_row(step, place) for step in steps)


def _find_condition_status(place: _Place, is_chosen: bool) -> NodeStatus:
    if is_chosen and not place.is_skipped:
        return NodeStatus.SUCCEEDED
    return place.unrecorded_status


def _is_skipped(path: _Path, other: _Path, is_passed: bool) -> bool:
    """The other path ran, or the run went past the condition and this path holds no row that
    it must write."""
    if other.holds_row:
        return True
    return is_passed and not path.holds_row and not _can_run_without_row(path.steps)


def _can_run_without_row(steps: Iterable[Step]) -> bool:
    """A step and a loop write a row when they start, and a condition writes none."""
    return all(
        isinstance(step, ConditionStep)
        and (_can_run_without_row(step.then) or _can_run_without_row(step.otherwise))
        for step in steps
    )


def _build_blocks_around_finish_check(
    body: Sequence[Step | FinishCheck],
) -> tuple[list[Step], list[Step]]:
    position = next(
        (index for index, entry in enumerate(body) if isinstance(entry, FinishCheck)), len(body)
    )
    return _list_steps(body[:position]), _list_steps(body[position:])


def _list_steps(body: Iterable[Step | FinishCheck]) -> list[Step]:
    return [entry for entry in body if not isinstance(entry, FinishCheck)]


def _find_detail(record: StepRecord) -> str | None:
    if record.status is StepStatus.FAILED:
        return record.error_message
    return record.detail
