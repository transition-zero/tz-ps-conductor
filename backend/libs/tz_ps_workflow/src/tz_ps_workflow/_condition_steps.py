from __future__ import annotations

import copy
from dataclasses import dataclass, replace
from typing import Final

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import validate_condition
from tz_ps_workflow._graph import CallStep, ConditionStep, ForEachStep, LoopStep, Step, StepCall
from tz_ps_workflow._names import validate_step_id
from tz_ps_workflow._references import Output, Reference
from tz_ps_workflow.errors import MissingArgumentError, locate_refusal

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
    with locate_refusal(condition_id):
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
    """``branch_input`` takes the place of ``BRANCH_INPUT``, level by level, so a nested
    condition first in the branch gets it too."""
    if branch_input is None and not steps:
        raise MissingArgumentError(
            f"the condition {condition_id!r} has no step before it, so an empty branch has "
            "nothing to give"
        )
    return tuple(_build_step_with_input(condition_id, step, branch_input) for step in steps)


def _build_step_with_input(condition_id: str, step: Step, branch_input: Reference | None) -> Step:
    if isinstance(step, StepCall):
        with locate_refusal(step.step_id, find_input_name(step.function)):
            arguments = tuple(
                _build_value_with_input(condition_id, value, branch_input)
                for value in step.arguments
            )
        return replace(step, arguments=arguments)
    if isinstance(step, LoopStep | ForEachStep):
        with locate_refusal(step.step_id, "start"):
            start = _build_value_with_input(condition_id, step.start, branch_input)
        return replace(step, start=start)
    if isinstance(step, CallStep):
        return _build_call_with_input(condition_id, step, branch_input)
    nested_input = branch_input if _is_branch_input(step.branch_input) else step.branch_input
    with locate_refusal(step.step_id):
        return replace(
            step,
            branch_input=nested_input,
            then=_build_branch_steps(step.step_id, step.then, nested_input),
            otherwise=_build_branch_steps(step.step_id, step.otherwise, nested_input),
        )


def _build_call_with_input(
    condition_id: str, call: CallStep, branch_input: Reference | None
) -> CallStep:
    """The function is not known until the call joins its workflow, so a call with nothing to
    read keeps no input, and a function that takes a network first then refuses the call for
    leaving it out."""
    if branch_input is None and _is_branch_input(call.input):
        return replace(call, input=None)
    with locate_refusal(call.step_id):
        call_input = _build_value_with_input(condition_id, call.input, branch_input)
    return replace(call, input=call_input)


def _build_value_with_input[T](
    condition_id: str, value: T, branch_input: Reference | None
) -> T | Reference:
    if not _is_branch_input(value):
        return value
    if branch_input is None:
        raise MissingArgumentError(
            f"the condition {condition_id!r} has no step before it, so the first step of a "
            "branch, which names no input, has nothing to read"
        )
    return branch_input


def _is_branch_input(value: object) -> bool:
    return isinstance(value, Output) and value == BRANCH_INPUT
