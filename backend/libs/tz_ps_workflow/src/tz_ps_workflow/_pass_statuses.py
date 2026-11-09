from __future__ import annotations

import itertools
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from typing import Final

from tz_ps_models import StepRecord, WorkflowRunStatus

from tz_ps_workflow._graph import (
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_loops_in_pass,
    iterate_steps_in_pass,
)
from tz_ps_workflow._node_statuses import NodeState, NodeStatus, list_node_statuses
from tz_ps_workflow._step_keys import build_pass_key, build_step_key_in_pass

_STATUSES_IN_ORDER: Final = (
    NodeStatus.FAILED,
    NodeStatus.RUNNING,
    NodeStatus.CANCELLED,
    NodeStatus.INFEASIBLE,
    NodeStatus.NOT_CONVERGED,
)


@dataclass(frozen=True)
class PassState:
    """``passes`` holds the pass of each loop around the loop, the outer loop first, and then
    the number of this pass: the ``passes`` of each node in the pass."""

    loop_key: str
    passes: tuple[int, ...]
    status: NodeStatus
    detail: str | None = None


def list_pass_statuses(
    graph: WorkflowGraph, step_records: Iterable[StepRecord], run_status: WorkflowRunStatus
) -> list[PassState]:
    """One state for each pass that ``list_node_statuses`` gives a loop, a pass before the
    passes of a loop inside it. The status is the first of ``failed``, ``running``,
    ``cancelled``, ``infeasible`` and ``not_converged`` that a node of the pass has, but not a
    node inside a loop in the pass. While a node of the pass has not started, the loop's own
    status counts too, and the status of a failed loop always counts for its last pass. Then
    the pass is ``skipped`` when the loop is skipped, ``not_started`` when no node started,
    and ``succeeded``. The ``detail`` is the detail of the first node, or of the loop, with
    the status."""
    node_states = list_node_statuses(graph, step_records, run_status)
    states_by_key = {state.step_key: state for state in node_states}
    return list(_iterate_pass_states(graph.steps, "", states_by_key))


def _iterate_pass_states(
    steps: Iterable[Step], pass_key: str, states: Mapping[str, NodeState]
) -> Iterator[PassState]:
    for loop in iterate_loops_in_pass(steps):
        loop_state = states[build_step_key_in_pass(pass_key, loop.step_id)]
        for loop_pass in _iterate_passes(loop, loop_state, states):
            yield loop_pass.build_state()
            yield from _iterate_pass_states(loop.steps, loop_pass.key, states)


def _iterate_passes(
    loop: LoopStep, loop_state: NodeState, states: Mapping[str, NodeState]
) -> Iterator[_Pass]:
    found = list(_iterate_pass_nodes(loop, loop_state, states))
    for number, (pass_key, nodes) in enumerate(found, start=1):
        yield _Pass(loop_state, pass_key, nodes, is_last=number == len(found))


def _iterate_pass_nodes(
    loop: LoopStep, loop_state: NodeState, states: Mapping[str, NodeState]
) -> Iterator[tuple[str, tuple[NodeState, ...]]]:
    """``list_node_statuses`` gives all the nodes of a pass, or none of them."""
    steps = list(iterate_steps_in_pass(loop.steps))
    for number in itertools.count(1):
        pass_key = build_pass_key(loop_state.step_key, number)
        keys = [build_step_key_in_pass(pass_key, step.step_id) for step in steps]
        if not keys or keys[0] not in states:
            return
        yield pass_key, tuple(states[key] for key in keys)


@dataclass(frozen=True)
class _Pass:
    loop: NodeState
    key: str
    nodes: tuple[NodeState, ...]
    is_last: bool

    def build_state(self) -> PassState:
        status = self._build_status()
        states = (*self.nodes, self.loop)
        detail = next((state.detail for state in states if state.status is status), None)
        return PassState(self.loop.step_key, self.nodes[0].passes, status, detail)

    def _build_status(self) -> NodeStatus:
        for status in _STATUSES_IN_ORDER:
            if self._has_node_with(status) or self._is_unfinished_in_loop_with(status):
                return status
        if self.loop.status is NodeStatus.SKIPPED:
            return NodeStatus.SKIPPED
        if all(node.status is NodeStatus.NOT_STARTED for node in self.nodes):
            return NodeStatus.NOT_STARTED
        return NodeStatus.SUCCEEDED

    def _has_node_with(self, status: NodeStatus) -> bool:
        return any(node.status is status for node in self.nodes)

    def _is_unfinished_in_loop_with(self, status: NodeStatus) -> bool:
        """A pass that did not reach its end takes the status of its loop, which runs, failed
        or was cancelled. The last pass of a failed loop takes it too, because the loop can
        fail after every step of the pass has a record, in its "finished when" test."""
        if self.loop.status is not status:
            return False
        is_failed_after_last_step = self.is_last and status is NodeStatus.FAILED
        return is_failed_after_last_step or self._has_node_with(NodeStatus.NOT_STARTED)
