from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Final, Literal, NoReturn, TypeAlias

from tz_ps_workflow.errors import UnsupportedConditionError

ComparisonOperator: TypeAlias = Literal["<", "<=", ">", ">=", "==", "!="]

ORDER_OPERATORS: Final = frozenset({"<", "<=", ">", ">="})


_NO_TRUTH_VALUE: Final = (
    "a condition has no truth value in Python: give it to add_condition or set_finished_when, "
    "and join two conditions with All(...) or Any(...) rather than with and, or or a chained "
    "comparison"
)


class Condition:
    def __bool__(self) -> NoReturn:
        raise UnsupportedConditionError(_NO_TRUTH_VALUE)


class Comparable:
    """Equality stays Python's, so a reference works as a dict key; ``Equal`` compares. ``-``,
    ``/`` and ``abs`` build the arithmetic of a condition."""

    def __bool__(self) -> NoReturn:
        raise UnsupportedConditionError(_NO_TRUTH_VALUE)

    def __lt__(self, other: object) -> Comparison:
        return Comparison(self, "<", other)

    def __le__(self, other: object) -> Comparison:
        return Comparison(self, "<=", other)

    def __gt__(self, other: object) -> Comparison:
        return Comparison(self, ">", other)

    def __ge__(self, other: object) -> Comparison:
        return Comparison(self, ">=", other)

    def __sub__(self, other: object) -> Subtraction:
        return Subtraction(self, other)

    def __rsub__(self, other: object) -> Subtraction:
        return Subtraction(other, self)

    def __truediv__(self, other: object) -> Division:
        return Division(self, other)

    def __rtruediv__(self, other: object) -> Division:
        return Division(other, self)

    def __abs__(self) -> Absolute:
        return Absolute(self)


@dataclass(frozen=True)
class _Arithmetic(Comparable):
    left: object
    right: object

    def __post_init__(self) -> None:
        if not (isinstance(self.left, Comparable) or isinstance(self.right, Comparable)):
            raise UnsupportedConditionError(
                f"{self!r} does arithmetic on two plain values; one side must be a reference"
            )


@dataclass(frozen=True)
class Subtraction(_Arithmetic): ...


@dataclass(frozen=True)
class Division(_Arithmetic): ...


@dataclass(frozen=True)
class Absolute(Comparable):
    value: object

    def __post_init__(self) -> None:
        if not isinstance(self.value, Comparable):
            raise UnsupportedConditionError(
                f"{self!r} takes the absolute value of a plain value; it must be a reference"
            )


Arithmetic: TypeAlias = Subtraction | Division | Absolute


def iterate_operand_parts(value: object) -> Iterator[object]:
    """``value``, and each part of its arithmetic, each before the parts inside it."""
    yield value
    if isinstance(value, Subtraction | Division):
        yield from iterate_operand_parts(value.left)
        yield from iterate_operand_parts(value.right)
    elif isinstance(value, Absolute):
        yield from iterate_operand_parts(value.value)


@dataclass(frozen=True)
class Comparison(Condition):
    left: object
    operator: ComparisonOperator
    right: object

    def __post_init__(self) -> None:
        if not (isinstance(self.left, Comparable) or isinstance(self.right, Comparable)):
            raise UnsupportedConditionError(
                f"{self.left!r} {self.operator} {self.right!r} compares two plain values; one "
                "side must be a reference"
            )


@dataclass(frozen=True, init=False)
class Equal(Comparison):
    def __init__(self, left: object, right: object) -> None:
        super().__init__(left, "==", right)


@dataclass(frozen=True, init=False)
class NotEqual(Comparison):
    def __init__(self, left: object, right: object) -> None:
        super().__init__(left, "!=", right)
