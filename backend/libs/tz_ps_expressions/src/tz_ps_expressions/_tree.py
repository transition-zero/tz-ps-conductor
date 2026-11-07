from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from enum import StrEnum


class Sense(StrEnum):
    EQUAL = "=="
    LESS_EQUAL = "<="
    GREATER_EQUAL = ">="


class FilterOperator(StrEnum):
    EQUAL = "="
    NOT_EQUAL = "!="
    IN = "in"
    NOT_IN = "not in"
    LIKE = "like"
    LESS = "<"
    LESS_EQUAL = "<="
    GREATER = ">"
    GREATER_EQUAL = ">="


class Operator(StrEnum):
    ADD = "+"
    SUBTRACT = "-"
    MULTIPLY = "*"
    DIVIDE = "/"


class Comparator(StrEnum):
    EQUAL = "=="
    NOT_EQUAL = "!="
    LESS = "<"
    LESS_EQUAL = "<="
    GREATER = ">"
    GREATER_EQUAL = ">="


class LogicalOperator(StrEnum):
    AND = "and"
    OR = "or"


@dataclass(frozen=True)
class Filter:
    """``key = value`` and the other single-value operators hold one value; ``key in (…)``
    and ``key not in (…)`` hold each, in the order written. ``step`` is the attribute read
    on the component ``key`` names, as in ``bus.carrier``. The name shorthand,
    ``Type["a"]`` or ``Type["a", "b"]``, is a ``name`` filter with ``=`` or ``in``.
    ``position`` is where the key starts."""

    key: str
    values: tuple[str, ...]
    position: int
    operator: FilterOperator = FilterOperator.EQUAL
    step: str | None = None


@dataclass(frozen=True)
class Quantity:
    """``component_type[filters].attribute``, or ``component_type[filters].step.attribute``
    one step through a reference. The names are opaque here: the framework decides what
    each, and each filter key, means. ``position`` is where the reference starts, or where
    its ``sum`` starts in a linear constraint's term; each other position is where its
    name starts."""

    component_type: str
    filters: tuple[Filter, ...]
    attribute: str
    position: int
    component_type_position: int
    attribute_position: int
    step: str | None = None
    step_position: int | None = None

    @property
    def name(self) -> str:
        steps = (self.component_type, self.step, self.attribute)
        return ".".join(step for step in steps if step is not None)


@dataclass(frozen=True)
class Selection:
    """``component_type[filters]`` with no attribute, which only a measure takes."""

    component_type: str
    filters: tuple[Filter, ...]
    position: int


@dataclass(frozen=True)
class Number:
    value: float
    position: int


@dataclass(frozen=True)
class Negation:
    operand: Expression
    position: int


@dataclass(frozen=True)
class Operation:
    """``position`` is where the operator stands."""

    operator: Operator
    left: Expression
    right: Expression
    position: int


@dataclass(frozen=True)
class Call:
    """``function(arguments, over=over)``. ``position`` is where the function's name
    starts."""

    function: str
    arguments: tuple[Expression, ...]
    position: int
    over: str | None = None
    over_position: int | None = None


@dataclass(frozen=True)
class Comparison:
    """``position`` is where the comparator stands."""

    comparator: Comparator
    left: Expression
    right: Expression
    position: int


@dataclass(frozen=True)
class LogicalOperation:
    """``position`` is where the operator stands."""

    operator: LogicalOperator
    left: Expression
    right: Expression
    position: int


@dataclass(frozen=True)
class LogicalNot:
    operand: Expression
    position: int


Condition = Comparison | LogicalOperation | LogicalNot

Expression = Number | Negation | Operation | Call | Quantity | Selection | Condition


@dataclass(frozen=True)
class ParsedConstraint:
    left: Expression
    sense: Sense
    right: Expression
    sense_position: int


def iterate_references(parsed: ParsedConstraint | Expression) -> Iterator[Quantity | Selection]:
    """Every quantity and selection, in the order written."""
    if not isinstance(parsed, ParsedConstraint):
        yield from _iterate_references(parsed)
        return
    for side in (parsed.left, parsed.right):
        yield from _iterate_references(side)


def _iterate_references(node: Expression) -> Iterator[Quantity | Selection]:
    match node:
        case Quantity() | Selection():
            yield node
        case Negation(operand=operand) | LogicalNot(operand=operand):
            yield from _iterate_references(operand)
        case (
            Operation(left=left, right=right)
            | Comparison(left=left, right=right)
            | LogicalOperation(left=left, right=right)
        ):
            yield from _iterate_references(left)
            yield from _iterate_references(right)
        case Call(arguments=arguments):
            for argument in arguments:
                yield from _iterate_references(argument)


def find_start(node: Expression) -> int:
    """Where the text of ``node`` starts."""
    if isinstance(node, Operation | Comparison | LogicalOperation):
        return find_start(node.left)
    return node.position
