from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Annotated, Any

from pydantic import ConfigDict, Field
from tz_ps_constraints import ConstraintSyntaxError, parse_constraint

from tz_ps_models.types import NamedModel, StorableText


class CustomConstraint(NamedModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    expression: Annotated[StorableText, Field(min_length=1)]
    description: StorableText = ""


@dataclass(frozen=True)
class ConstraintProblem:
    index: int
    """Where the constraint stands in the network's list, from 0."""

    name: str
    message: str
    position: int | None = None
    """The 0-based offset in the expression, in code points, of the character at fault."""


def normalise_constraints(value: Any) -> tuple[CustomConstraint, ...]:
    """Raises ValueError for a name held twice, ignoring case."""
    constraints = tuple(
        item if isinstance(item, CustomConstraint) else CustomConstraint.model_validate(item)
        for item in (value or ())
    )
    validate_distinct_constraint_names(constraint.name for constraint in constraints)
    return constraints


def validate_distinct_constraint_names(names: Iterable[str]) -> None:
    """Names are compared ignoring case, as network names are."""
    held = list(names)
    counts = Counter(name.lower() for name in held)
    repeated = sorted({name for name in held if counts[name.lower()] > 1})
    if repeated:
        raise ValueError(f"constraint names are not unique: {repeated}")


def list_syntax_problems(constraints: Sequence[CustomConstraint]) -> list[ConstraintProblem]:
    problems = []
    for index, constraint in enumerate(constraints):
        try:
            parse_constraint(constraint.expression)
        except ConstraintSyntaxError as refusal:
            problems.append(
                ConstraintProblem(index, constraint.name, refusal.message, refusal.position)
            )
    return problems
