from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Final

from tz_ps_workflow._graph import (
    BranchesStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_steps_in_pass,
)
from tz_ps_workflow._step_keys import is_pass_number, parse_step_key
from tz_ps_workflow.errors import (
    StepKeyInBranchError,
    StepKeyNotFoundError,
    TypeMismatchError,
)

_START_ROLE: Final = "the run starts from"


def validate_stop_key(graph: WorkflowGraph, up_to: object) -> str | None:
    if up_to is None:
        return None
    return _validate_step_key(graph, up_to, "the run stops after")


def validate_start_key(graph: WorkflowGraph, step_key: object) -> str:
    return _validate_step_key(graph, step_key, _START_ROLE)


def read_start_key(step_key: object) -> str:
    """The type check of a start key, with no check against the graph: a retry under a key the
    store already holds compares the key the caller gave and reads no graph."""
    return _read_key(step_key, _START_ROLE)


def _read_key(step_key: object, role: str) -> str:
    if not isinstance(step_key, str):
        raise TypeMismatchError(f"{role} {step_key!r}, which is not a str")
    return step_key


def _validate_step_key(graph: WorkflowGraph, step_key: object, role: str) -> str:
    """A key names a step, a loop or a pass of a loop, with the key of each pass around it in
    front, and a condition has no row, so no key names it. A pass number is checked against
    the count of passes when its loop starts, and ``RunStart.validate_passes_ran`` checks it
    at launch against the passes a loop takes from an earlier run."""
    key = _read_key(step_key, role)
    if not _holds_row(graph.steps, parse_step_key(key)):
        raise StepKeyNotFoundError(
            f"the workflow {graph.name!r} has no step, loop or pass with the key {key!r}"
        )
    return key


def _holds_row(steps: Iterable[Step], parts: Sequence[str]) -> bool:
    """``parts`` alternate a step id and a pass number, the outer loop first."""
    step_id, *rest = parts
    step = _find_step_with_row(steps, step_id)
    if step is None:
        return False
    if not rest:
        return True
    _validate_not_inside_a_branch(step, rest)
    if not isinstance(step, LoopStep | ForEachStep) or not is_pass_number(rest[0]):
        return False
    return len(rest) == 1 or _holds_row(step.steps, rest[1:])


def _validate_not_inside_a_branch(step: Step, rest: Sequence[str]) -> None:
    """A branch runs in parallel with the others, so a run cannot start or stop part way
    through one; it reuses or runs the whole branches step (decision 3 of #1437)."""
    if isinstance(step, BranchesStep) and is_pass_number(rest[0]):
        raise StepKeyInBranchError(
            f"the key names the branch {rest[0]!r} of the branches step {step.step_id!r}, and a "
            f"run starts or stops at the whole branches step {step.step_id!r}, never inside one "
            "of its branches"
        )


def _find_step_with_row(steps: Iterable[Step], step_id: str) -> Step | None:
    with_rows = (
        step for step in iterate_steps_in_pass(steps) if not isinstance(step, ConditionStep)
    )
    return next((step for step in with_rows if step.step_id == step_id), None)
