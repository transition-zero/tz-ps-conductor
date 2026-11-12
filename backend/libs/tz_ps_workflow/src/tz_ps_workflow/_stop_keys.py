from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from typing import Final

from tz_ps_workflow._graph import (
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_steps_in_pass,
)
from tz_ps_workflow.errors import StepKeyNotFoundError, TypeMismatchError

_SEPARATOR: Final = "/"
_PASS_NUMBER: Final = re.compile(r"[1-9][0-9]*")


def validate_stop_key(graph: WorkflowGraph, up_to: object) -> str | None:
    """A key names a step, a loop or a pass of a loop, with the key of each pass around it in
    front, and a condition has no row, so no key names it. A pass number is checked against the
    count of passes only when its loop starts."""
    if up_to is None:
        return None
    if not isinstance(up_to, str):
        raise TypeMismatchError(f"the run stops after {up_to!r}, which is not a str")
    if not _holds_row(graph.steps, up_to.split(_SEPARATOR)):
        raise StepKeyNotFoundError(
            f"the workflow {graph.name!r} has no step, loop or pass with the key {up_to!r}"
        )
    return up_to


def _holds_row(steps: Iterable[Step], parts: Sequence[str]) -> bool:
    """``parts`` alternate a step id and a pass number, the outer loop first."""
    step_id, *rest = parts
    step = _find_step_with_row(steps, step_id)
    if step is None:
        return False
    if not rest:
        return True
    if not isinstance(step, LoopStep | ForEachStep) or not _PASS_NUMBER.fullmatch(rest[0]):
        return False
    return len(rest) == 1 or _holds_row(step.steps, rest[1:])


def _find_step_with_row(steps: Iterable[Step], step_id: str) -> Step | None:
    with_rows = (
        step for step in iterate_steps_in_pass(steps) if not isinstance(step, ConditionStep)
    )
    return next((step for step in with_rows if step.step_id == step_id), None)
