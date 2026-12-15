from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import Final

from tz_ps_models import StepRecord, StepStatus, WorkflowRunStatus

from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    FunctionDefinition,
    Loop,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
    iterate_steps_in_pass,
)
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._recording_runs import RecordingRowFinder, read_pass_count
from tz_ps_workflow._step_keys import (
    build_call_key_prefix,
    build_pass_key,
    build_pass_row_key,
    build_step_key_in_pass,
    find_pass_number,
)


class NodeStatus(StrEnum):
    """Holds the value of each ``StepStatus``, so a record's status is a node status too."""

    NOT_STARTED = "not_started"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    INFEASIBLE = "infeasible"
    NOT_CONVERGED = "not_converged"
    FAILED = "failed"
    CANCELLED = "cancelled"
    STOPPED = "stopped"
    REUSED = "reused"
    SKIPPED = "skipped"


_FINISHED_CALL_STATUSES: Final = frozenset(
    {NodeStatus.SUCCEEDED, NodeStatus.INFEASIBLE, NodeStatus.NOT_CONVERGED}
)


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
    graph: WorkflowGraph,
    step_records: Iterable[StepRecord],
    run_status: WorkflowRunStatus,
    find_recording_row: RecordingRowFinder | None = None,
) -> list[NodeState]:
    """One state for each step, loop and condition, for each pass of the loops around it, in
    the order of the graph. A loop with no pass gives its body for pass 1. A node with a
    record answers the status of the record. A node with no record answers ``reused`` in a
    reused pass or loop, ``skipped`` when the run did not take its path, and ``not_started``
    in all other cases. A condition has no record, and answers ``succeeded`` when the run went
    through it. When both paths of a condition can run with no record, a condition in either
    path answers ``succeeded``. The engine writes some records late, so the answer shows only
    what the records show. Each pass writes a row of its own, but a run from before those rows
    shows no pass that ran no step. A run that reuses a loop whole writes no row of its passes,
    so ``find_recording_row`` gives their count. Without it such a loop shows one pass."""
    functions = {function.name: function for function in graph.functions}
    walk = _Walk(
        {record.step_key: record for record in step_records}, find_recording_row, functions
    )
    top = _TOP.build_gone_past_place() if run_status is WorkflowRunStatus.SUCCEEDED else _TOP
    return list(walk.iterate_block(graph.steps, top))


@dataclass(frozen=True)
class _Place:
    """Where a block of steps runs. ``prefix`` goes in front of each step id: the key of the
    pass, or of the call, that runs the block."""

    loop_key: str
    passes: tuple[int, ...]
    prefix: str
    is_skipped: bool
    has_run_gone_past: bool
    is_reused: bool

    @property
    def unrecorded_status(self) -> NodeStatus:
        if self.is_reused:
            return NodeStatus.REUSED
        return NodeStatus.SKIPPED if self.is_skipped else NodeStatus.NOT_STARTED

    def build_step_key(self, step_id: str) -> str:
        return build_step_key_in_pass(self.prefix, step_id)

    def build_pass_place(self, loop_key: str, pass_number: int) -> _Place:
        prefix = build_pass_key(loop_key, pass_number)
        return replace(self, loop_key=loop_key, passes=(*self.passes, pass_number), prefix=prefix)

    def build_call_place(self, call_key: str) -> _Place:
        return replace(self, prefix=build_call_key_prefix(call_key))

    def build_skipped_place(self) -> _Place:
        return replace(self, is_skipped=True)

    def build_gone_past_place(self) -> _Place:
        return replace(self, has_run_gone_past=True)

    def build_reused_place(self) -> _Place:
        return replace(self, is_reused=True)


_TOP: Final = _Place(
    loop_key="", passes=(), prefix="", is_skipped=False, has_run_gone_past=False, is_reused=False
)


@dataclass(frozen=True)
class _Path:
    steps: tuple[Step, ...]
    holds_record: bool

    def is_skipped(self, other: _Path, place: _Place) -> bool:
        if other.holds_record:
            return True
        must_write = not _can_run_without_record(self.steps)
        return place.has_run_gone_past and not self.holds_record and must_write


class _Walk:
    def __init__(
        self,
        records: Mapping[str, StepRecord],
        find_recording_row: RecordingRowFinder | None,
        functions: Mapping[str, FunctionDefinition],
    ) -> None:
        self._records = records
        self._find_recording_row = find_recording_row
        self._functions = functions

    def iterate_block(self, steps: Sequence[Step], place: _Place) -> Iterator[NodeState]:
        for step, step_place in zip(steps, self._list_step_places(steps, place), strict=True):
            yield from self._iterate_step(step, step_place)

    def _list_step_places(self, steps: Sequence[Step], place: _Place) -> list[_Place]:
        """A record of a later step shows that the run went past each step before it."""
        places: list[_Place] = []
        for step in reversed(steps):
            places.append(place)
            if self._has_record(step, place):
                place = place.build_gone_past_place()
        return places[::-1]

    def _iterate_step(self, step: Step, place: _Place) -> Iterator[NodeState]:
        match step:
            case StepCall():
                yield self._build_state(step.step_id, place, place.unrecorded_status)
            case CallStep():
                yield from self._iterate_call(step, place)
            case LoopStep() | ForEachStep():
                yield from self._iterate_loop(step, place)
            case ConditionStep():
                yield from self._iterate_condition(step, place)

    def _iterate_call(self, call: CallStep, place: _Place) -> Iterator[NodeState]:
        """The call's own row, then each step of its function at its key in this call. A reused
        call ran no step, and a call that ended with an output went past each of its steps,
        unless a loop of its function stopped the run."""
        call_state = self._build_state(call.step_id, place, place.unrecorded_status)
        yield call_state
        call_place = place.build_call_place(call_state.step_key)
        steps = self._functions[call.function_name].steps
        if call_state.status is NodeStatus.REUSED:
            call_place = call_place.build_reused_place()
        elif call_state.status in _FINISHED_CALL_STATUSES and not self._holds_stopped_run(
            steps, call_place
        ):
            call_place = call_place.build_gone_past_place()
        yield from self.iterate_block(steps, call_place)

    def _iterate_loop(self, loop: Loop, place: _Place) -> Iterator[NodeState]:
        yield self._build_state(loop.step_id, place, place.unrecorded_status)
        *earlier, last = self._list_pass_places(loop, place)
        for pass_place in earlier:
            yield from self.iterate_block(loop.steps, pass_place.build_gone_past_place())
        yield from self._iterate_last_pass(loop, last)

    def _list_pass_places(self, loop: Loop, place: _Place) -> list[_Place]:
        """Pass 1 when no record has a pass yet, so a loop that has not started gives its body."""
        loop_key = place.build_step_key(loop.step_id)
        last_pass = self._calculate_pass_count(loop_key)
        if self._is_finished_in_later_pass(loop, place.build_pass_place(loop_key, last_pass)):
            last_pass += 1
        return [
            self._build_pass_place(place, loop_key, number) for number in range(1, last_pass + 1)
        ]

    def _build_pass_place(self, place: _Place, loop_key: str, pass_number: int) -> _Place:
        """A reused pass, and each pass of a reused loop, ran no step in this run."""
        pass_place = place.build_pass_place(loop_key, pass_number)
        rows = (loop_key, build_pass_row_key(loop_key, pass_number))
        if any(self._find_status(row) is StepStatus.REUSED for row in rows):
            return pass_place.build_reused_place()
        return pass_place

    def _is_finished_in_later_pass(self, loop: Loop, place: _Place) -> bool:
        """A record after the "finished when" test shows that the test ended the loop in a
        later pass, which wrote no record."""
        _, after = _build_blocks_around_finish_check(_list_body(loop))
        is_converged = self._find_status(place.loop_key) is StepStatus.SUCCEEDED
        return is_converged and self._holds_record(after, place)

    def _iterate_last_pass(self, loop: Loop, place: _Place) -> Iterator[NodeState]:
        """A loop records ``not_converged`` after its last pass ends, unless a loop inside
        that pass stopped the run."""
        status = self._find_status(place.loop_key)
        if status is StepStatus.SUCCEEDED:
            yield from self._iterate_finished_pass(loop, place)
        elif status is StepStatus.NOT_CONVERGED and not self._holds_stopped_loop(loop, place):
            yield from self.iterate_block(loop.steps, place.build_gone_past_place())
        else:
            yield from self.iterate_block(loop.steps, place)

    def _iterate_finished_pass(self, loop: Loop, place: _Place) -> Iterator[NodeState]:
        """The loop ended in this pass, so the run went past each step before a "finished when"
        test, and no step after the test ran."""
        before, after = _build_blocks_around_finish_check(_list_body(loop))
        finished = place.build_gone_past_place()
        yield from self.iterate_block(before, finished)
        yield from self.iterate_block(after, finished.build_skipped_place())

    def _holds_stopped_loop(self, loop: Loop, place: _Place) -> bool:
        return self._holds_stopped_run(loop.steps, place)

    def _holds_stopped_run(self, steps: Iterable[Step], place: _Place) -> bool:
        """A loop of a call's function stops the run from inside the call."""
        for step in iterate_steps_in_pass(steps):
            if isinstance(step, LoopStep | ForEachStep) and self._has_stopped_run(step, place):
                return True
            if isinstance(step, CallStep) and self._holds_stopped_run(
                self._functions[step.function_name].steps,
                place.build_call_place(place.build_step_key(step.step_id)),
            ):
                return True
        return False

    def _has_stopped_run(self, loop: Loop, place: _Place) -> bool:
        """At its pass limit only a ``STOP`` loop stops the run, but every loop passes on the
        stop of a loop inside it."""
        if self._find_status(place.build_step_key(loop.step_id)) is not StepStatus.NOT_CONVERGED:
            return False
        last = self._list_pass_places(loop, place)[-1]
        return _is_stopped_at_limit(loop) or self._holds_stopped_loop(loop, last)

    def _iterate_condition(self, condition: ConditionStep, place: _Place) -> Iterator[NodeState]:
        if place.is_reused:
            yield self._build_state(condition.step_id, place, NodeStatus.REUSED)
            yield from self.iterate_block((*condition.then, *condition.otherwise), place)
            return
        then = _Path(condition.then, self._holds_record(condition.then, place))
        otherwise = _Path(condition.otherwise, self._holds_record(condition.otherwise, place))
        is_reached = then.holds_record or otherwise.holds_record or place.has_run_gone_past
        is_succeeded = is_reached and not place.is_skipped
        status = NodeStatus.SUCCEEDED if is_succeeded else place.unrecorded_status
        yield self._build_state(condition.step_id, place, status)
        for path, other in ((then, otherwise), (otherwise, then)):
            path_place = place.build_skipped_place() if path.is_skipped(other, place) else place
            yield from self.iterate_block(path.steps, path_place)

    def _build_state(self, step_id: str, place: _Place, unrecorded: NodeStatus) -> NodeState:
        step_key = place.build_step_key(step_id)
        record = self._records.get(step_key)
        if record is None:
            return NodeState(step_key, step_id, place.passes, unrecorded)
        status = NodeStatus(record.status.value)
        return NodeState(step_key, step_id, place.passes, status, record.reason)

    def _find_status(self, step_key: str) -> StepStatus | None:
        record = self._records.get(step_key)
        return None if record is None else record.status

    def _calculate_pass_count(self, loop_key: str) -> int:
        own = max(self._list_pass_numbers(loop_key), default=0)
        return own or self._read_recorded_pass_count(loop_key) or 1

    def _read_recorded_pass_count(self, loop_key: str) -> int:
        find_row = self._find_recording_row
        return 0 if find_row is None else read_pass_count(find_row, loop_key)

    def _list_pass_numbers(self, loop_key: str) -> list[int]:
        numbers = (find_pass_number(step_key, loop_key) for step_key in self._records)
        return [number for number in numbers if number is not None]

    def _has_record(self, step: Step, place: _Place) -> bool:
        """A condition writes no record, so a record in one of its paths stands for it."""
        if isinstance(step, ConditionStep):
            return self._holds_record((*step.then, *step.otherwise), place)
        return place.build_step_key(step.step_id) in self._records

    def _holds_record(self, steps: Iterable[Step], place: _Place) -> bool:
        return any(self._has_record(step, place) for step in steps)


def _can_run_without_record(steps: Iterable[Step]) -> bool:
    """A step and a loop write a record when they start, and a condition writes none."""
    return all(
        isinstance(step, ConditionStep)
        and (_can_run_without_record(step.then) or _can_run_without_record(step.otherwise))
        for step in steps
    )


def _list_body(loop: Loop) -> Sequence[Step | FinishCheck]:
    return loop.body if isinstance(loop, LoopStep) else loop.steps


def _is_stopped_at_limit(loop: Loop) -> bool:
    return isinstance(loop, LoopStep) and loop.on_limit is OnLimit.STOP


def _build_blocks_around_finish_check(
    body: Sequence[Step | FinishCheck],
) -> tuple[list[Step], list[Step]]:
    position = next(
        (index for index, entry in enumerate(body) if isinstance(entry, FinishCheck)), len(body)
    )
    return _list_steps(body[:position]), _list_steps(body[position:])


def _list_steps(body: Iterable[Step | FinishCheck]) -> list[Step]:
    return [entry for entry in body if not isinstance(entry, FinishCheck)]
