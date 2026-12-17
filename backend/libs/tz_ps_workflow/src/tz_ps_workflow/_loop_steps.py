from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import validate_condition
from tz_ps_workflow._folder_ids import validate_step_ids_beside_folders
from tz_ps_workflow._graph import FinishCheck, ForEachStep, LoopStep, Step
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
    StopConditionInForEachError,
    TypeMismatchError,
    locate_refusal,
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
    *,
    is_unfinished: bool = False,
) -> LoopStep:
    """``start`` is the input of the first pass. A reference's type is checked when the loop
    joins its workflow. ``is_unfinished`` leaves out the check that the body holds one
    finished-when test."""
    validate_step_ids_beside_folders(_list_body_steps(body), "a loop body", "a pass")
    with locate_refusal(loop_id):
        checked_start = _validate_loop(loop_id, start)
        if not is_unfinished:
            _validate_stop_condition_count(loop_id, body)
        _validate_limit(loop_id, limit)
    return LoopStep(loop_id, checked_start, copy.deepcopy(limit.max_passes), limit.on_limit, body)


def _validate_loop(loop_id: str, start: Reference | None) -> Reference:
    validate_step_id(loop_id)
    if start is None:
        raise MissingArgumentError(
            f"the loop {loop_id!r} has no step before it, so its first pass has no input"
        )
    return start


@dataclass(frozen=True)
class LoopList:
    """Where a loop over a list starts, and the items of its passes."""

    start: object
    items: object


def build_for_each_step(
    loop_id: str, loop_list: LoopList, body: tuple[Step | FinishCheck, ...]
) -> ForEachStep:
    """``start`` is None when no step comes before the loop and the call names no start. Each
    reference's type is checked when the loop joins its workflow."""
    validate_step_ids_beside_folders(_list_body_steps(body), "a loop body", "a pass")
    with locate_refusal(loop_id):
        return _build_checked_for_each(loop_id, loop_list, body)


def _build_checked_for_each(
    loop_id: str, loop_list: LoopList, body: tuple[Step | FinishCheck, ...]
) -> ForEachStep:
    validate_step_id(loop_id)
    with locate_refusal(loop_id, "start"):
        if loop_list.start is None:
            raise MissingArgumentError(
                f"the loop {loop_id!r} has no step before it and no start, so its first pass "
                "has no input"
            )
        start = _validate_reference(loop_id, "start", loop_list.start)
    with locate_refusal(loop_id, "items"):
        items = _validate_reference(loop_id, "items", loop_list.items)
    return ForEachStep(loop_id, start, items, _validate_for_each_body(loop_id, body))


def _list_body_steps(body: tuple[Step | FinishCheck, ...]) -> list[Step]:
    return [entry for entry in body if not isinstance(entry, FinishCheck)]


def _validate_reference(loop_id: str, part: str, value: object) -> Reference:
    if not isinstance(value, Reference):
        raise TypeMismatchError(
            f"the loop {loop_id!r} takes {value!r} as its {part}, which is not a reference: "
            "Var(...), Output(...), LoopInput() or LoopItem()"
        )
    return value


def _validate_for_each_body(loop_id: str, body: tuple[Step | FinishCheck, ...]) -> tuple[Step, ...]:
    if any(isinstance(entry, FinishCheck) for entry in body):
        raise StopConditionInForEachError(
            f"the body of the loop {loop_id!r} calls set_finished_when, and a loop over a list "
            "runs one pass for each item, with no stop condition"
        )
    if not body:
        raise EmptyLoopBodyError(
            f"the body of the loop {loop_id!r} holds no step, and the pass of a loop over a list "
            "gives the output of its last step"
        )
    return tuple(entry for entry in body if not isinstance(entry, FinishCheck))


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
        with locate_refusal(loop_id, "max_passes"):
            validate_plain_value(limit.max_passes, place)
            validate_value_type(limit.max_passes, int, place)
            if cast(int, limit.max_passes) < 1:
                raise InvalidPassLimitError(
                    f"{place} holds {limit.max_passes!r}, and a loop runs one pass or more"
                )
