from __future__ import annotations

import copy
from dataclasses import dataclass, replace
from typing import Final

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import validate_condition
from tz_ps_workflow._graph import ConditionStep, Step, StepCall, iterate_steps
from tz_ps_workflow._names import validate_step_id
from tz_ps_workflow._references import Output, Reference
from tz_ps_workflow.errors import MissingArgumentError

# No step id is empty, so this names the input of a branch until its condition gives one.
BRANCH_INPUT: Final = Output("")


@dataclass(frozen=True)
class Branches:
    then: tuple[Step, ...]
    otherwise: tuple[Step, ...]


def build_condition_step(
    condition_id: str,
    condition: Condition | Reference,
    branch_input: Reference | None,
    branches: Branches,
) -> ConditionStep:
    """``branch_input`` is what an empty branch gives, and what the first step of a branch
    reads when it names no input."""
    validate_step_id(condition_id)
    validate_condition(condition, f"the condition of {condition_id!r}")
    return ConditionStep(
        condition_id,
        copy.deepcopy(condition),
        branch_input,
        _build_branch_steps(condition_id, branches.then, branch_input),
        _build_branch_steps(condition_id, branches.otherwise, branch_input),
    )


def _build_branch_steps(
    condition_id: str, steps: tuple[Step, ...], branch_input: Reference | None
) -> tuple[Step, ...]:
    if branch_input is not None:
        return tuple(_build_step_with_input(step, branch_input) for step in steps)
    if not steps or _holds_branch_input(steps):
        raise MissingArgumentError(
            f"the condition {condition_id!r} has no step before it, so a branch that is empty, "
            "or whose first step names no input, has nothing to read"
        )
    return steps


def _holds_branch_input(steps: tuple[Step, ...]) -> bool:
    return any(BRANCH_INPUT in _list_inputs(step) for step in iterate_steps(steps))


def _list_inputs(step: Step) -> tuple[object, ...]:
    return step.arguments if isinstance(step, StepCall) else (step.branch_input,)


def _build_step_with_input(step: Step, branch_input: Reference) -> Step:
    if isinstance(step, StepCall):
        arguments = (_build_value_with_input(value, branch_input) for value in step.arguments)
        return replace(step, arguments=tuple(arguments))
    return replace(
        step,
        branch_input=_build_value_with_input(step.branch_input, branch_input),
        then=tuple(_build_step_with_input(inner, branch_input) for inner in step.then),
        otherwise=tuple(_build_step_with_input(inner, branch_input) for inner in step.otherwise),
    )


def _build_value_with_input[T](value: T, branch_input: Reference) -> T | Reference:
    return branch_input if isinstance(value, Output) and value == BRANCH_INPUT else value
