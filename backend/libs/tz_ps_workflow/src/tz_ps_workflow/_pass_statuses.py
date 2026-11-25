from __future__ import annotations

import itertools
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass

from pydantic import JsonValue
from tz_ps_models import StepRecord, WorkflowRunStatus

from tz_ps_workflow._graph import (
    CallStep,
    ForEachStep,
    FunctionDefinition,
    Loop,
    Step,
    WorkflowGraph,
    iterate_loops_in_pass,
    iterate_steps_in_pass,
)
from tz_ps_workflow._node_statuses import NodeState, NodeStatus, list_node_statuses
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


def list_pass_statuses(
    graph: WorkflowGraph, step_records: Iterable[StepRecord], run_status: WorkflowRunStatus
) -> list[PassState]:
    """One state for each pass that ``list_node_statuses`` gives a loop, a pass before the
    passes of a loop inside it. A pass answers the status, the reason and the item of its own
    row, which the engine writes. A pass with no row answers ``skipped`` or ``reused`` when its
    loop is skipped or reused, and ``not_started`` in every other case. A loop over a list
    knows its count of passes only when it starts, so a pass of it with no row has no state,
    and nor has a loop inside that pass."""
    records = list(step_records)
    node_states = list_node_statuses(graph, records, run_status)
    walk = _PassWalk(
        {state.step_key: state for state in node_states},
        {record.step_key: record for record in records},
        {function.name: function for function in graph.functions},
    )
    return list(walk.iterate_pass_states(graph.steps, ""))


@dataclass(frozen=True)
class _PassWalk:
    states: Mapping[str, NodeState]
    rows: Mapping[str, StepRecord]
    functions: Mapping[str, FunctionDefinition]

    def iterate_pass_states(self, steps: Iterable[Step], pass_key: str) -> Iterator[PassState]:
        """The passes of each loop in the block, then of each loop inside a call in it."""
        yield from self._iterate_loop_pass_states(steps, pass_key)
        for call in iterate_steps_in_pass(steps):
            function = (
                self.functions.get(call.function_name) if isinstance(call, CallStep) else None
            )
            if function is not None:
                call_key = build_step_key_in_pass(pass_key, call.step_id)
                yield from self.iterate_pass_states(function.steps, build_call_key_prefix(call_key))

    def _iterate_loop_pass_states(
        self, steps: Iterable[Step], pass_key: str
    ) -> Iterator[PassState]:
        for loop in iterate_loops_in_pass(steps):
            loop_state = self.states[build_step_key_in_pass(pass_key, loop.step_id)]
            for number in self._iterate_pass_numbers(loop, loop_state):
                row = self.rows.get(build_pass_row_key(loop_state.step_key, number))
                if row is None and isinstance(loop, ForEachStep):
                    continue
                yield _build_pass_state(loop_state, number, row)
                inner_pass_key = build_pass_key(loop_state.step_key, number)
                yield from self.iterate_pass_states(loop.steps, inner_pass_key)

    def _iterate_pass_numbers(self, loop: Loop, loop_state: NodeState) -> Iterator[int]:
        """``list_node_statuses`` gives all the nodes of a pass, or none of them."""
        first_step = next(iterate_steps_in_pass(loop.steps), None)
        if first_step is None:
            return
        for number in itertools.count(1):
            pass_key = build_pass_key(loop_state.step_key, number)
            if build_step_key_in_pass(pass_key, first_step.step_id) not in self.states:
                return
            yield number


def _build_pass_state(loop_state: NodeState, number: int, row: StepRecord | None) -> PassState:
    passes = (*loop_state.passes, number)
    if row is not None:
        status = NodeStatus(row.status.value)
        return PassState(loop_state.step_key, passes, status, row.reason, row.item)
    if loop_state.status in {NodeStatus.SKIPPED, NodeStatus.REUSED}:
        return PassState(loop_state.step_key, passes, loop_state.status)
    return PassState(loop_state.step_key, passes, NodeStatus.NOT_STARTED)
