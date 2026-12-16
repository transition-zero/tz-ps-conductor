from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from pydantic import ValidationError
from tz_ps_expressions import (
    Expression,
    Negation,
    Number,
    ParsedConstraint,
    parse_constraint,
)
from tz_ps_models import (
    ConstraintProblem,
    ConstraintSyntaxError,
    CustomConstraint,
    InvalidConstraintsError,
)

from tz_ps_workflow.errors import (
    BoundNotFoundError,
    ConstraintNotFoundError,
    MalformedConstraintError,
)


@dataclass(frozen=True)
class ConstraintBound:
    """``start`` and ``end`` hold the side that is one number, without the spaces around it."""

    constraint: CustomConstraint
    value: float
    start: int
    end: int

    @property
    def name(self) -> str:
        return self.constraint.name

    def build_changed_constraint(self, value: float) -> CustomConstraint:
        expression = self.constraint.expression
        changed = expression[: self.start] + _build_number_text(value) + expression[self.end :]
        return self.constraint.model_copy(update={"expression": changed})


def build_constraint(name: str, expression: str, description: str) -> CustomConstraint:
    try:
        return CustomConstraint(name=name, expression=expression, description=description)
    except ValidationError as error:
        problems = "; ".join(problem["msg"] for problem in error.errors())
        raise MalformedConstraintError(
            f"no network can hold the constraint {name!r} of {expression!r}: {problems}"
        ) from error


def find_constraint_index(constraints: Sequence[CustomConstraint], name: str) -> int | None:
    """Names ignore case, as ``validate_distinct_constraint_names`` compares them."""
    wanted = name.lower()
    return next(
        (index for index, held in enumerate(constraints) if held.name.lower() == wanted), None
    )


def get_constraint_index(constraints: Sequence[CustomConstraint], name: str) -> int:
    index = find_constraint_index(constraints, name)
    if index is None:
        held = [constraint.name for constraint in constraints]
        raise ConstraintNotFoundError(
            f"the network holds no constraint named {name!r}; it holds {held}"
        )
    return index


def get_bound(constraint: CustomConstraint, index: int) -> ConstraintBound:
    """``index`` is where the constraint stands in the network's list, for the refusal."""
    bounds = _list_bounds(constraint, _parse(constraint, index))
    if len(bounds) != 1:
        raise BoundNotFoundError(
            f"the constraint {constraint.name!r} needs exactly one side that is a number alone, "
            f"the bound that update_constraint changes, and {constraint.expression!r} has "
            f"{len(bounds)}"
        )
    return bounds[0]


def _parse(constraint: CustomConstraint, index: int) -> ParsedConstraint:
    try:
        return parse_constraint(constraint.expression)
    except ConstraintSyntaxError as refusal:
        problem = ConstraintProblem(index, constraint.name, refusal.message, refusal.position)
        raise InvalidConstraintsError([problem]) from refusal


def _list_bounds(constraint: CustomConstraint, parsed: ParsedConstraint) -> list[ConstraintBound]:
    text = constraint.expression
    sense_end = parsed.sense_position + len(parsed.sense)
    sides = ((parsed.left, 0, parsed.sense_position), (parsed.right, sense_end, len(text)))
    return [
        ConstraintBound(constraint, value, *_calculate_span_without_spaces(text, start, end))
        for side, start, end in sides
        if (value := _find_number(side)) is not None
    ]


def _find_number(expression: Expression) -> float | None:
    match expression:
        case Number(value=value):
            return value
        case Negation(operand=operand):
            negated = _find_number(operand)
            return None if negated is None else -negated
        case _:
            return None


def _calculate_span_without_spaces(text: str, start: int, end: int) -> tuple[int, int]:
    written = text[start:end]
    return start + len(written) - len(written.lstrip()), end - len(written) + len(written.rstrip())


def _build_number_text(value: float) -> str:
    """The shortest text that reads back as ``value``, with no ``.0`` on a whole number."""
    return repr(float(value)).removesuffix(".0")
