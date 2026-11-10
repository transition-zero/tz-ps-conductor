from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from typing import Final

from tz_ps_workflow import three_valued
from tz_ps_workflow._comparisons import Arithmetic, Comparison, Condition, iterate_operand_parts
from tz_ps_workflow._references import PassNumber, Previous, Reference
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
    """Each reference, pass read and plain value that the condition reads, also through its
    arithmetic."""
    parts = iterate_condition_parts(condition)
    return (part for part in parts if not isinstance(part, Condition | Arithmetic))


def iterate_condition_parts(condition: Condition | Reference) -> Iterator[object]:
    """``condition``, and each part of it, each before the parts inside it."""
    yield condition
    if isinstance(condition, Comparison):
        yield from (*iterate_operand_parts(condition.left), *iterate_operand_parts(condition.right))
    elif isinstance(condition, All | Any):
        for joined in condition.conditions:
            yield from iterate_condition_parts(joined)
    elif isinstance(condition, Not):
        yield from iterate_condition_parts(condition.condition)


def list_previous_reads(condition: Condition | Reference) -> list[Previous]:
    """Each ``Previous(...)`` that the condition reads, once, in the order of its first read."""
    parts = iterate_condition_parts(condition)
    return list(dict.fromkeys(part for part in parts if isinstance(part, Previous)))


def is_three_valued(condition: Condition | Reference) -> bool:
    """In pass 1, a test that reads ``Previous(...)`` gives no value, a third value."""
    return bool(list_previous_reads(condition))


def has_pass_read(condition: Condition | Reference) -> bool:
    return any(
        isinstance(part, PassNumber | Previous) for part in iterate_condition_parts(condition)
    )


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


# The function of tz_ps_workflow.three_valued that a three-valued test calls for each join.
THREE_VALUED_FUNCTIONS: Final[Mapping[type[All | Any | Not], Callable[..., object]]] = {
    All: three_valued.All,
    Any: three_valued.Any,
    Not: three_valued.Not,
}
