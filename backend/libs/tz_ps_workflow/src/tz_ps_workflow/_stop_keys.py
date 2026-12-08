from __future__ import annotations

from collections.abc import Iterable, Sequence

from tz_ps_workflow._graph import (
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_steps_in_pass,
)
from tz_ps_workflow._step_keys import is_pass_number, parse_step_key
from tz_ps_workflow.errors import StepKeyNotFoundError, TypeMismatchError


def validate_stop_key(graph: WorkflowGraph, up_to: object) -> str | None:
    if up_to is None:
        return None
    return _validate_step_key(graph, up_to, "the run stops after")


def validate_start_key(graph: WorkflowGraph, step_key: object) -> str:
    return _validate_step_key(graph, step_key, "the run starts from")


def _validate_step_key(graph: WorkflowGraph, step_key: object, role: str) -> str:
    """A key names a step, a loop or a pass of a loop, with the key of each pass around it in
    front, and a condition has no row, so no key names it. A pass number is checked against
    the count of passes when its loop starts, and ``RunStart.validate_passes_ran`` checks it
    at launch against the passes a loop takes from an earlier run."""
    if not isinstance(step_key, str):
        raise TypeMismatchError(f"{role} {step_key!r}, which is not a str")
    if not _holds_row(graph.steps, parse_step_key(step_key)):
        raise StepKeyNotFoundError(
            f"the workflow {graph.name!r} has no step, loop or pass with the key {step_key!r}"
        )
    return step_key


def _holds_row(steps: Iterable[Step], parts: Sequence[str]) -> bool:
    """``parts`` alternate a step id and a pass number, the outer loop first."""
    step_id, *rest = parts
    step = _find_step_with_row(steps, step_id)
    if step is None:
        return False
    if not rest:
        return True
    if not isinstance(step, LoopStep | ForEachStep) or not is_pass_number(rest[0]):
        return False
    return len(rest) == 1 or _holds_row(step.steps, rest[1:])


def _find_step_with_row(steps: Iterable[Step], step_id: str) -> Step | None:
    with_rows = (
        step for step in iterate_steps_in_pass(steps) if not isinstance(step, ConditionStep)
    )
    return next((step for step in with_rows if step.step_id == step_id), None)
