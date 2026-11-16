from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Final, cast

from tz_ps_workflow._step_keys import build_pass_row_key
from tz_ps_workflow._step_outputs import serialize_plain_value
from tz_ps_workflow.errors import InvalidBranchValuesError, InvalidParallelLimitError

# A branch is numbered as a pass is, from 1, so every step key stays a safe path.
FIRST_BRANCH: Final = 1


@dataclass(frozen=True)
class Branch:
    """One branch of a branches step: its number from 1, its row key and its own values."""

    number: int
    row_key: str
    values: Mapping[str, object]
    stored_values: dict[str, bool | int | float | str | None]


@dataclass(frozen=True)
class BranchRun:
    """What the engine needs to run the branches of one branches step."""

    branches_key: str
    body_function: Callable[..., object]
    start: object
    variables: Mapping[str, object]
    branches: tuple[Branch, ...]
    max_parallel: int


def build_branches(branches_key: str, over: Mapping[str, tuple[object, ...]]) -> tuple[Branch, ...]:
    """Branch ``n`` takes the ``n``th value of every tuple. Raises InvalidBranchValuesError for
    an empty ``over``, an empty tuple, or tuples of different lengths, which the builder
    refuses too; a hand-edited module reaches these."""
    _validate_over(branches_key, over)
    count = len(next(iter(over.values())))
    return tuple(
        _build_branch(branches_key, number, over)
        for number in range(FIRST_BRANCH, count + FIRST_BRANCH)
    )


def validate_parallel_limit(branches_key: str, max_parallel: object) -> int:
    if isinstance(max_parallel, bool) or not isinstance(max_parallel, int) or max_parallel < 1:
        raise InvalidParallelLimitError(
            f"the branches step {branches_key!r} has the parallel limit {max_parallel!r}, and one "
            "branch or more runs at a time"
        )
    return max_parallel


def _build_branch(branches_key: str, number: int, over: Mapping[str, tuple[object, ...]]) -> Branch:
    row_key = build_pass_row_key(branches_key, number)
    values = {name: held[number - FIRST_BRANCH] for name, held in over.items()}
    stored = serialize_plain_value(values, f"the values of the branch {row_key!r}")
    # The builder admits a scalar alone for a branch value, so the stored form is a scalar.
    return Branch(
        number, row_key, values, cast("dict[str, bool | int | float | str | None]", stored)
    )


def _validate_over(branches_key: str, over: Mapping[str, tuple[object, ...]]) -> None:
    if not over:
        raise InvalidBranchValuesError(
            f"the branches step {branches_key!r} names no branch value, and a branches step runs "
            "one branch for each set of values"
        )
    lengths = {len(values) for values in over.values()}
    if lengths == {0}:
        raise InvalidBranchValuesError(
            f"the branches step {branches_key!r} holds no value for any branch, and it runs one "
            "branch or more"
        )
    if len(lengths) > 1:
        counted = ", ".join(f"{name!r} holds {len(values)}" for name, values in over.items())
        raise InvalidBranchValuesError(
            f"the branches step {branches_key!r} has branch values of different lengths "
            f"({counted}); branch n takes the nth value of each"
        )
