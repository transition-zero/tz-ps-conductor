from __future__ import annotations

import copy
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, cast

from tz_ps_workflow._graph import BranchesStep, FinishCheck, Step, StepCall, iterate_steps
from tz_ps_workflow._names import validate_step_id, validate_variable_name
from tz_ps_workflow._references import Reference
from tz_ps_workflow._step_definition import is_save_step
from tz_ps_workflow._step_outputs import serialize_plain_value
from tz_ps_workflow._values import validate_plain_value, validate_value_type
from tz_ps_workflow.errors import (
    EmptyBranchBodyError,
    InvalidBranchValuesError,
    InvalidParallelLimitError,
    MissingArgumentError,
    SaveInBranchError,
    StopConditionInForEachError,
    TypeMismatchError,
)

DEFAULT_MAX_PARALLEL: Final = 4


@dataclass(frozen=True)
class BranchList:
    """Where every branch starts, the named values of each branch, and how many branches may
    run at once."""

    start: object
    over: Mapping[str, tuple[object, ...]]
    max_parallel: object


def build_branches_step(
    branches_id: str, branch_list: BranchList, body: tuple[Step | FinishCheck, ...]
) -> BranchesStep:
    """``start`` is None when no step comes before the branches and the call names none. Each
    reference's type is checked when the branches step joins its workflow."""
    validate_step_id(branches_id)
    if branch_list.start is None:
        raise MissingArgumentError(
            f"the branches step {branches_id!r} has no step before it and no start, so its "
            "branches have nothing to start from"
        )
    start = _validate_start(branches_id, branch_list.start)
    over = _validate_over(branches_id, branch_list.over)
    _validate_max_parallel(branches_id, branch_list.max_parallel)
    steps = _validate_body(branches_id, body)
    return BranchesStep(branches_id, start, over, copy.deepcopy(branch_list.max_parallel), steps)


def _validate_start(branches_id: str, value: object) -> Reference:
    if not isinstance(value, Reference):
        raise TypeMismatchError(
            f"the branches step {branches_id!r} takes {value!r} as its start, which is not a "
            "reference: Var(...), Output(...), LoopInput() or LoopItem()"
        )
    return value


def _validate_over(
    branches_id: str, over: Mapping[str, tuple[object, ...]]
) -> Mapping[str, tuple[object, ...]]:
    if not over:
        raise InvalidBranchValuesError(
            f"the branches step {branches_id!r} names no branch value, and over names one or "
            "more, as over={'price': (80.0, 120.0)}"
        )
    for name, values in over.items():
        _validate_value_name(branches_id, name)
        _validate_values(branches_id, name, values)
    _validate_one_length(branches_id, over)
    return {name: copy.deepcopy(values) for name, values in over.items()}


def _validate_value_name(branches_id: str, name: str) -> None:
    """A branch value becomes a parameter of the body function, so it takes a variable's own
    spelling."""
    if not isinstance(name, str):
        raise InvalidBranchValuesError(
            f"the branches step {branches_id!r} names the branch value {name!r}, which is not a "
            "name"
        )
    validate_variable_name(name)


def _validate_values(branches_id: str, name: str, values: object) -> None:
    place = f"the branch value {name!r} of the branches step {branches_id!r}"
    if not isinstance(values, tuple):
        raise InvalidBranchValuesError(
            f"{place} holds {values!r}, and each branch value holds a tuple of one value for "
            "each branch"
        )
    if not values:
        raise InvalidBranchValuesError(
            f"{place} holds no value, and a branches step runs one branch or more"
        )
    for position, value in enumerate(values, start=1):
        validate_plain_value(value, f"{place}, branch {position},")
        _validate_scalar_value(f"{place}, branch {position},", value)


def _validate_scalar_value(place: str, value: object) -> None:
    """A branch value becomes a column of the report and a field of the branch outcome, both
    of which hold a scalar. The serialized form is what the outcome keeps, so an Enum member
    passes on the scalar it writes as."""
    if isinstance(serialize_plain_value(value, place), bool | int | float | str | None):
        return
    raise InvalidBranchValuesError(
        f"{place} holds {value!r}, and a branch value is one bool, int, float, str or None: "
        "it becomes a column of the report and a field of the branch outcome"
    )


def _validate_one_length(branches_id: str, over: Mapping[str, tuple[object, ...]]) -> None:
    """Branch ``n`` takes the ``n``th member of every tuple, so every tuple is one length."""
    lengths = {name: len(values) for name, values in over.items()}
    if len(set(lengths.values())) > 1:
        counted = ", ".join(f"{name!r} holds {count}" for name, count in lengths.items())
        raise InvalidBranchValuesError(
            f"the branches step {branches_id!r} has branch values of different lengths "
            f"({counted}); branch n takes the nth value of each, so every one holds the same "
            "number"
        )


def _validate_max_parallel(branches_id: str, max_parallel: object) -> None:
    if isinstance(max_parallel, Reference):
        return
    place = f"the max_parallel of the branches step {branches_id!r}"
    validate_plain_value(max_parallel, place)
    validate_value_type(max_parallel, int, place)
    if cast(int, max_parallel) < 1:
        raise InvalidParallelLimitError(
            f"{place} holds {max_parallel!r}, and one branch or more runs at a time"
        )


def _validate_body(branches_id: str, body: tuple[Step | FinishCheck, ...]) -> tuple[Step, ...]:
    if any(isinstance(entry, FinishCheck) for entry in body):
        raise StopConditionInForEachError(
            f"the body of the branches step {branches_id!r} calls set_finished_when, and a "
            "branches step runs one branch for each set of values, with no stop condition"
        )
    steps = tuple(entry for entry in body if not isinstance(entry, FinishCheck))
    if not steps:
        raise EmptyBranchBodyError(
            f"the body of the branches step {branches_id!r} holds no step, and a branch gives "
            "the output of its last step"
        )
    _validate_no_save(branches_id, steps)
    return steps


def _validate_no_save(branches_id: str, steps: tuple[Step, ...]) -> None:
    """Decision 12 of #1437: four saves of one network would make the first branch to finish
    the current version, so the result of a run would depend on timing."""
    for step in iterate_steps(steps):
        if isinstance(step, StepCall) and is_save_step(step.function):
            raise SaveInBranchError(
                f"the step {step.step_id!r} of the branches step {branches_id!r} saves a network, "
                "and a branch saves none; read the branch's output after the run instead"
            )
