from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import validate_condition
from tz_ps_workflow._graph import FinishCheck, LoopStep, Step
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._names import validate_step_id
from tz_ps_workflow._references import Reference
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    DuplicateStopConditionError,
    InvalidPassLimitError,
    MissingArgumentError,
    MissingStopConditionError,
    set_refusal_place,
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
) -> LoopStep:
    """``start`` is the input of the first pass. A reference's type is checked when the loop
    joins its workflow."""
    with set_refusal_place(loop_id):
        return _build_checked_loop_step(loop_id, start, body, limit)


def _build_checked_loop_step(
    loop_id: str,
    start: Reference | None,
    body: tuple[Step | FinishCheck, ...],
    limit: LoopLimit,
) -> LoopStep:
    validate_step_id(loop_id)
    if start is None:
        raise MissingArgumentError(
            f"the loop {loop_id!r} has no step before it, so its first pass has no input"
        )
    _validate_stop_condition_count(loop_id, body)
    _validate_limit(loop_id, limit)
    return LoopStep(loop_id, start, copy.deepcopy(limit.max_passes), limit.on_limit, body)


def build_finish_check(condition: Condition | Reference, value: object) -> FinishCheck:
    validate_condition(condition, "set_finished_when")
    if not isinstance(value, Reference):
        validate_plain_value(value, "the value of set_finished_when")
    return FinishCheck(copy.deepcopy(condition), copy.deepcopy(value))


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
        # A literal never reaches the graph check, which places a reference, so it is placed
        # here or nowhere.
        with set_refusal_place(loop_id, "max_passes"):
            validate_plain_value(limit.max_passes, place)
            validate_value_type(limit.max_passes, int, place)
            if cast(int, limit.max_passes) < 1:
                raise InvalidPassLimitError(
                    f"{place} holds {limit.max_passes!r}, and a loop runs one pass or more"
                )
