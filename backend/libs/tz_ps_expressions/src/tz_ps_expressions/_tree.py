"""Each node's ``end`` is the code point just past its text, so ``text[start:end]`` is
the node, where ``find_start`` gives ``start``. A name, an operator and a sense are each
one ASCII token, so each ``*_end`` is its start plus its length."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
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
    end: int = field(kw_only=True)


@dataclass(frozen=True)
class Quantity:
    """``component_type[filters].attribute``, or ``component_type[filters].step.attribute``
    one step through a reference. The names are opaque here: the framework decides what
    each, and each filter key, means. ``position`` is where the reference starts and
    ``end`` is where that ends; each other position is where its name starts."""

    component_type: str
    filters: tuple[Filter, ...]
    attribute: str
    position: int
    component_type_position: int
    attribute_position: int
    step: str | None = None
    step_position: int | None = None
    end: int = field(kw_only=True)

    @property
    def name(self) -> str:
        steps = (self.component_type, self.step, self.attribute)
        return ".".join(step for step in steps if step is not None)

    @property
    def component_type_end(self) -> int:
        return self.component_type_position + len(self.component_type)

    @property
    def attribute_end(self) -> int:
        return self.attribute_position + len(self.attribute)

    @property
    def step_end(self) -> int | None:
        if self.step is None or self.step_position is None:
            return None
        return self.step_position + len(self.step)


@dataclass(frozen=True)
class Selection:
    """``component_type[filters]`` with no attribute, which only a measure takes."""

    component_type: str
    filters: tuple[Filter, ...]
    position: int
    end: int = field(kw_only=True)

    @property
    def component_type_end(self) -> int:
        return self.position + len(self.component_type)


@dataclass(frozen=True)
class Number:
    value: float
    position: int
    end: int = field(kw_only=True)


@dataclass(frozen=True)
class Negation:
    operand: Expression
    position: int
    end: int = field(kw_only=True)


@dataclass(frozen=True)
class Operation:
    """``position`` is where the operator stands."""

    operator: Operator
    left: Expression
    right: Expression
    position: int
    end: int = field(kw_only=True)

    @property
    def operator_end(self) -> int:
        return self.position + len(self.operator)


@dataclass(frozen=True)
class Call:
    """``function(arguments, over=over)``. ``position`` is where the function's name
    starts."""

    function: str
    arguments: tuple[Expression, ...]
    position: int
    over: str | None = None
    over_position: int | None = None
    end: int = field(kw_only=True)

    @property
    def over_end(self) -> int | None:
        if self.over is None or self.over_position is None:
            return None
        return self.over_position + len(self.over)


@dataclass(frozen=True)
class Comparison:
    """``position`` is where the comparator stands."""

    comparator: Comparator
    left: Expression
    right: Expression
    position: int
    end: int = field(kw_only=True)

    @property
    def operator_end(self) -> int:
        return self.position + len(self.comparator)


@dataclass(frozen=True)
class LogicalOperation:
    """``position`` is where the operator stands."""

    operator: LogicalOperator
    left: Expression
    right: Expression
    position: int
    end: int = field(kw_only=True)

    @property
    def operator_end(self) -> int:
        return self.position + len(self.operator)


@dataclass(frozen=True)
class LogicalNot:
    operand: Expression
    position: int
    end: int = field(kw_only=True)


Condition = Comparison | LogicalOperation | LogicalNot

Expression = Number | Negation | Operation | Call | Quantity | Selection | Condition


@dataclass(frozen=True)
class ParsedConstraint:
    left: Expression
    sense: Sense
    right: Expression
    sense_position: int

    @property
    def sense_end(self) -> int:
        return self.sense_position + len(self.sense)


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
