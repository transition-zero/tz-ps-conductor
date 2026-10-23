from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Final

from tz_ps_workflow._comparisons import Comparison, Condition
from tz_ps_workflow._references import Reference
from tz_ps_workflow.errors import UnsupportedConditionError

_LEAST_JOINED: Final = 2


@dataclass(frozen=True, init=False)
class All(Condition):
    conditions: tuple[Condition | Reference, ...]

    def __init__(self, *conditions: Condition | Reference) -> None:
        object.__setattr__(self, "conditions", _validate_joined(type(self).__name__, conditions))


@dataclass(frozen=True, init=False)
class Any(Condition):
    conditions: tuple[Condition | Reference, ...]

    def __init__(self, *conditions: Condition | Reference) -> None:
        object.__setattr__(self, "conditions", _validate_joined(type(self).__name__, conditions))


@dataclass(frozen=True)
class Not(Condition):
    condition: Condition | Reference

    def __post_init__(self) -> None:
        validate_condition(self.condition, "Not(...)")


def validate_condition(condition: object, place: str) -> None:
    if not isinstance(condition, Condition | Reference):
        raise UnsupportedConditionError(
            f"{place} holds {condition!r}, which is neither a reference nor a condition"
        )


def iterate_condition_sides(condition: Condition | Reference) -> Iterator[object]:
    """Each reference and plain value that the condition reads."""
    if isinstance(condition, Comparison):
        yield from (condition.left, condition.right)
    elif isinstance(condition, All | Any):
        for joined in condition.conditions:
            yield from iterate_condition_sides(joined)
    elif isinstance(condition, Not):
        yield from iterate_condition_sides(condition.condition)
    else:
        yield condition


def _validate_joined(
    name: str, conditions: tuple[Condition | Reference, ...]
) -> tuple[Condition | Reference, ...]:
    if len(conditions) < _LEAST_JOINED:
        raise UnsupportedConditionError(
            f"{name}(...) joins two conditions or more, and it holds {len(conditions)}"
        )
    for condition in conditions:
        validate_condition(condition, f"{name}(...)")
    return conditions
