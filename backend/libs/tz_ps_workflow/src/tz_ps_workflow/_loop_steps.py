from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import validate_condition
from tz_ps_workflow._graph import FinishCheck, ForEachStep, LoopUntilStep, Step
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._names import validate_step_id
from tz_ps_workflow._references import Reference
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    DuplicateStopConditionError,
    EmptyLoopBodyError,
    InvalidPassLimitError,
    MissingArgumentError,
    MissingStopConditionError,
    UnexpectedStopConditionError,
    UnsupportedLoopItemsError,
)


@dataclass(frozen=True)
class LoopLimit:
    max_passes: object
    on_limit: OnLimit


def build_loop_step(
    loop_id: str,
    start: Reference | None,
    body: tuple[Step | FinishCheck, ...],
    limit: LoopLimit,
) -> LoopUntilStep:
    """``start`` is the input of the first pass. A reference's type is checked when the loop
    joins its workflow."""
    validate_step_id(loop_id)
    if start is None:
        raise MissingArgumentError(
            f"the loop {loop_id!r} has no step before it, so its first pass has no input"
        )
    _validate_stop_condition_count(loop_id, body)
    _validate_limit(loop_id, limit)
    return LoopUntilStep(loop_id, start, copy.deepcopy(limit.max_passes), limit.on_limit, body)


def build_for_each_step(
    loop_id: str, start: Reference | None, items: object, body: tuple[Step | FinishCheck, ...]
) -> ForEachStep:
    """``start`` is the input of the first pass, and ``items`` reads the step that holds one
    item for each pass. A reference's type is checked when the loop joins its workflow."""
    validate_step_id(loop_id)
    if start is None:
        raise MissingArgumentError(
            f"the loop {loop_id!r} has no step before it, so its first pass has no input"
        )
    _validate_no_stop_condition(loop_id, body)
    steps = _validate_body_steps(loop_id, body)
    return ForEachStep(loop_id, start, _validate_items(loop_id, items), steps)


def build_finish_check(condition: Condition | Reference, value: object) -> FinishCheck:
    validate_condition(condition, "set_finished_when")
    if not isinstance(value, Reference):
        validate_plain_value(value, "the value of set_finished_when")
    return FinishCheck(copy.deepcopy(condition), copy.deepcopy(value))


def _validate_items(loop_id: str, items: object) -> Reference:
    if not isinstance(items, Reference):
        raise UnsupportedLoopItemsError(
            f"the items of the loop {loop_id!r} hold {items!r}, and a loop over a list reads "
            "the output of a step, as items=Output('years-of-base')"
        )
    return items


def _validate_body_steps(loop_id: str, body: tuple[Step | FinishCheck, ...]) -> tuple[Step, ...]:
    steps = tuple(item for item in body if not isinstance(item, FinishCheck))
    if not steps:
        raise EmptyLoopBodyError(f"the body of the loop {loop_id!r} holds no step")
    return steps


def _validate_no_stop_condition(loop_id: str, body: tuple[Step | FinishCheck, ...]) -> None:
    if any(isinstance(item, FinishCheck) for item in body):
        raise UnexpectedStopConditionError(
            f"the body of the loop {loop_id!r} calls set_finished_when, and a loop over a list "
            "runs one pass for each item, so it has no stop condition"
        )


def _validate_stop_condition_count(loop_id: str, body: tuple[Step | FinishCheck, ...]) -> None:
    count = sum(isinstance(item, FinishCheck) for item in body)
    if count == 0:
        raise MissingStopConditionError(
            f"the body of the loop {loop_id!r} calls no set_finished_when, so it cannot stop"
        )
    if count > 1:
        raise DuplicateStopConditionError(
            f"the body of the loop {loop_id!r} calls set_finished_when {count} times; join "
            "two causes with Any(...) in one call"
        )


def _validate_limit(loop_id: str, limit: LoopLimit) -> None:
    validate_value_type(limit.on_limit, OnLimit, f"the on_limit of the loop {loop_id!r}")
    if not isinstance(limit.max_passes, Reference):
        place = f"the max_passes of the loop {loop_id!r}"
        validate_plain_value(limit.max_passes, place)
        validate_value_type(limit.max_passes, int, place)
        if cast(int, limit.max_passes) < 1:
            raise InvalidPassLimitError(
                f"{place} holds {limit.max_passes!r}, and a loop runs one pass or more"
            )
