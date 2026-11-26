"""Each node's ``end`` is the code point just past its text, so ``text[start:end]`` is
the node, where ``find_start`` gives ``start``. A name, an operator and a sense are each
one ASCII token, so each ``*_end`` is its start plus its length."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from enum import StrEnum

from tz_ps_models.expressions import Quantity, Reference, Selection


class Sense(StrEnum):
    EQUAL = "=="
    LESS_EQUAL = "<="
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


def iterate_references(parsed: ParsedConstraint | Expression) -> Iterator[Reference]:
    """Every quantity and selection, in the order written."""
    if not isinstance(parsed, ParsedConstraint):
        yield from _iterate_references(parsed)
        return
    for side in (parsed.left, parsed.right):
        yield from _iterate_references(side)


def _iterate_references(node: Expression) -> Iterator[Reference]:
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


def iterate_calls(parsed: ParsedConstraint | Expression) -> Iterator[Call]:
    """Every function call, in the order written."""
    if not isinstance(parsed, ParsedConstraint):
        yield from _iterate_calls(parsed)
        return
    for side in (parsed.left, parsed.right):
        yield from _iterate_calls(side)


def _iterate_calls(node: Expression) -> Iterator[Call]:
    match node:
        case Negation(operand=operand) | LogicalNot(operand=operand):
            yield from _iterate_calls(operand)
        case (
            Operation(left=left, right=right)
            | Comparison(left=left, right=right)
            | LogicalOperation(left=left, right=right)
        ):
            yield from _iterate_calls(left)
            yield from _iterate_calls(right)
        case Call(arguments=arguments):
            yield node
            for argument in arguments:
                yield from _iterate_calls(argument)


def find_start(node: Expression) -> int:
    """Where the text of ``node`` starts."""
    if isinstance(node, Operation | Comparison | LogicalOperation):
        return find_start(node.left)
    return node.position
