from __future__ import annotations

import itertools
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from typing import Final

from pydantic import JsonValue
from tz_ps_models import StepRecord, WorkflowRunStatus

from tz_ps_workflow._graph import (
    CallStep,
    ForEachStep,
    FunctionDefinition,
    Loop,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_steps_in_pass,
)
from tz_ps_workflow._node_statuses import NodeState, NodeStatus, list_node_statuses
from tz_ps_workflow._recording_runs import RecordingRowFinder
from tz_ps_workflow._step_keys import (
    build_call_key_prefix,
    build_pass_key,
    build_pass_row_key,
    build_step_key_in_pass,
)


@dataclass(frozen=True)
class PassState:
    """``passes`` holds the pass of each loop around the loop, the outer loop first, and then
    the number of this pass: the ``passes`` of each node in the pass. ``item`` is the item of a
    pass of a loop over a list, as JSON."""

    loop_key: str
    passes: tuple[int, ...]
    status: NodeStatus
    detail: str | None = None
    item: JsonValue = None


_WITHOUT_A_PASS_ROW: Final = frozenset({NodeStatus.SKIPPED, NodeStatus.REUSED})


def list_pass_statuses(
    graph: WorkflowGraph,
    step_records: Iterable[StepRecord],
    run_status: WorkflowRunStatus,
    find_recording_row: RecordingRowFinder | None = None,
) -> list[PassState]:
    """One state for each pass that ``list_node_statuses`` gives a loop, a pass before the
    passes of a loop inside it. A pass answers the status, the reason and the item of its own
    row, which the engine writes. A pass with no row answers ``skipped`` or ``reused`` when its
    loop is skipped or reused, and ``not_started`` in every other case. A loop over a list
    knows its count of passes only when it starts, so a pass of it with no row has no state,
    and nor has a loop inside that pass. A pass of a loop this run reuses whole has no row of
    its own, so it answers the item of its row in the run that recorded it, which
    ``find_recording_row`` reads."""
    records = list(step_records)
    node_states = list_node_statuses(graph, records, run_status, find_recording_row)
    walk = _PassWalk(
        {state.step_key: state for state in node_states},
        {record.step_key: record for record in records},
        find_recording_row,
        {function.name: function for function in graph.functions},
    )
    return list(walk.iterate_pass_states(graph.steps, ""))


@dataclass(frozen=True)
class _PassRows:
    """``own`` is the row this run wrote for the pass. ``recorded`` is its row in the run that
    recorded it, which a pass of a loop this run reuses whole has instead."""

    own: StepRecord | None
    recorded: StepRecord | None

    @property
    def is_absent(self) -> bool:
        return self.own is None and self.recorded is None

    @property
    def recorded_item(self) -> JsonValue:
        return None if self.recorded is None else self.recorded.item


@dataclass(frozen=True)
class _PassWalk:
    states: Mapping[str, NodeState]
    rows: Mapping[str, StepRecord]
    find_recording_row: RecordingRowFinder | None
    functions: Mapping[str, FunctionDefinition]

    def iterate_pass_states(self, steps: Iterable[Step], pass_key: str) -> Iterator[PassState]:
        """In the order of the graph, so the passes of a loop inside a call come at the call."""
        for step in iterate_steps_in_pass(steps):
            if isinstance(step, CallStep):
                call_key = build_step_key_in_pass(pass_key, step.step_id)
                function = self.functions[step.function_name]
                yield from self.iterate_pass_states(function.steps, build_call_key_prefix(call_key))
            elif isinstance(step, LoopStep | ForEachStep):
                yield from self._iterate_loop_pass_states(step, pass_key)

    def _iterate_loop_pass_states(self, loop: Loop, pass_key: str) -> Iterator[PassState]:
        loop_state = self.states[build_step_key_in_pass(pass_key, loop.step_id)]
        for number in self._iterate_pass_numbers(loop, loop_state):
            rows = self._read_pass_rows(loop_state.step_key, number)
            if rows.is_absent and isinstance(loop, ForEachStep):
                continue
            yield _build_pass_state(loop_state, number, rows)
            inner_pass_key = build_pass_key(loop_state.step_key, number)
            yield from self.iterate_pass_states(loop.steps, inner_pass_key)

    def _iterate_numbers_of_pass_rows(self, loop_state: NodeState) -> Iterator[int]:
        for number in itertools.count(1):
            if self._read_pass_rows(loop_state.step_key, number).is_absent:
                return
            yield number

    def _read_pass_rows(self, loop_key: str, number: int) -> _PassRows:
        row_key = build_pass_row_key(loop_key, number)
        own = self.rows.get(row_key)
        if own is not None or self.find_recording_row is None:
            return _PassRows(own, None)
        return _PassRows(None, self.find_recording_row(row_key))

    def _iterate_pass_numbers(self, loop: Loop, loop_state: NodeState) -> Iterator[int]:
        """``list_node_statuses`` gives all the nodes of a pass, or none of them. A pass of a
        loop whose body holds no step runs no step, so it has no node and its row answers for
        it."""
        first_step = next(iterate_steps_in_pass(loop.steps), None)
        if first_step is None:
            yield from self._iterate_numbers_of_pass_rows(loop_state)
            return
        for number in itertools.count(1):
            pass_key = build_pass_key(loop_state.step_key, number)
            if build_step_key_in_pass(pass_key, first_step.step_id) not in self.states:
                return
            yield number


def _build_pass_state(loop_state: NodeState, number: int, rows: _PassRows) -> PassState:
    passes = (*loop_state.passes, number)
    if rows.own is not None:
        status = NodeStatus(rows.own.status.value)
        return PassState(loop_state.step_key, passes, status, rows.own.reason, rows.own.item)
    status = (
        loop_state.status if loop_state.status in _WITHOUT_A_PASS_ROW else NodeStatus.NOT_STARTED
    )
    return PassState(loop_state.step_key, passes, status, item=rows.recorded_item)
