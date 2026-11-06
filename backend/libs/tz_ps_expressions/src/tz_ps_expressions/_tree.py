from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace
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
class Term:
    coefficient: float
    quantity: Quantity


@dataclass(frozen=True)
class Constant:
    value: float


@dataclass(frozen=True)
class ParsedConstraint:
    left: Expression
    sense: Sense
    right: Expression
    sense_position: int


@dataclass(frozen=True)
class LinearConstraint:
    """``sum(terms) <sense> constant``. A quantity written twice stays two terms."""

    terms: tuple[Term, ...]
    sense: Sense
    constant: float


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


_LINEAR_OPERATORS = frozenset({FilterOperator.EQUAL, FilterOperator.IN})


def find_new_form_position(parsed: ParsedConstraint) -> int | None:
    """Where the constraint first leaves the linear form ``as_linear_constraint`` reads: a
    sum of numbers and of ``sum(Type[filters].attribute)``, each times a number, with
    ``=`` and ``in`` filters only. None when it never does."""
    for side in (parsed.left, parsed.right):
        position = _find_new_form_position(side)
        if position is not None:
            return position
    return None


def _find_new_form_position(node: Expression) -> int | None:
    match node:
        case Number():
            return None
        case Negation(operand=operand):
            return _find_new_form_position(operand)
        case Operation(operator=Operator.ADD | Operator.SUBTRACT, left=left, right=right):
            position = _find_new_form_position(left)
            return position if position is not None else _find_new_form_position(right)
        case Operation(operator=Operator.MULTIPLY, left=left, right=Call() as right) if _is_number(
            left
        ):
            return _find_new_form_position(right)
        case Call(function="sum", arguments=(Quantity() as quantity,), over=None) if (
            quantity.step is None
            and all(
                found.operator in _LINEAR_OPERATORS and found.step is None
                for found in quantity.filters
            )
        ):
            return None
    return find_start(node)


def _is_number(node: Expression) -> bool:
    return isinstance(node, Number) or (isinstance(node, Negation) and _is_number(node.operand))


def find_start(node: Expression) -> int:
    """Where the text of ``node`` starts."""
    if isinstance(node, Operation | Comparison | LogicalOperation):
        return find_start(node.left)
    return node.position


def as_linear_constraint(parsed: ParsedConstraint) -> LinearConstraint | None:
    """None when ``find_new_form_position`` finds a construct the linear form lacks."""
    if find_new_form_position(parsed) is not None:
        return None
    terms = [*_iterate_terms(parsed.left, 1.0)]
    terms += [*_iterate_terms(parsed.right, -1.0)]
    variables = tuple(term for term in terms if isinstance(term, Term))
    constant = -sum((term.value for term in terms if isinstance(term, Constant)), 0.0)
    return LinearConstraint(terms=variables, sense=parsed.sense, constant=constant)


def _iterate_terms(node: Expression, sign: float) -> Iterator[Term | Constant]:
    """Each term on the left of ``<sense> 0``, signed by the side it stands on."""
    match node:
        case Number(value=value):
            yield Constant(sign * value)
        case Negation(operand=operand):
            yield from _iterate_terms(operand, -sign)
        case Operation(operator=Operator.ADD, left=left, right=right):
            yield from _iterate_terms(left, sign)
            yield from _iterate_terms(right, sign)
        case Operation(operator=Operator.SUBTRACT, left=left, right=right):
            yield from _iterate_terms(left, sign)
            yield from _iterate_terms(right, -sign)
        case Operation(operator=Operator.MULTIPLY, left=left, right=right):
            yield from _iterate_terms(right, sign * _calculate_number(left))
        case Call(arguments=(Quantity() as quantity,), position=position):
            yield Term(sign, replace(quantity, position=position))


def _calculate_number(node: Expression) -> float:
    if isinstance(node, Negation):
        return -_calculate_number(node.operand)
    assert isinstance(node, Number)
    return node.value
