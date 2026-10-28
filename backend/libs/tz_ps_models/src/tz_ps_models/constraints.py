from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field
from tz_ps_expressions import ConstraintSyntaxError, parse_constraint

from tz_ps_models.types import NamedModel, StorableText


class CustomConstraint(NamedModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    expression: Annotated[StorableText, Field(min_length=1)]
    description: StorableText = ""


class ProblemSeverity(StrEnum):
    ERROR = "error"
    WARNING = "warning"


@dataclass(frozen=True)
class ConstraintProblem:
    """A save refuses an ``ERROR`` and keeps a constraint whose problems are all
    ``WARNING``s."""

    index: int
    """Where the constraint stands in the network's list, from 0."""

    name: str
    message: str
    position: int | None = None
    """The 0-based offset in the expression, in code points, of the character at fault."""

    severity: ProblemSeverity = ProblemSeverity.ERROR


@dataclass(frozen=True)
class QuantityMatchCount:
    """How many components one quantity of a constraint matches on a network: each
    ``variable`` is a decision variable of the solve, each ``constant`` a fixed number,
    such as a fixed capacity or an input."""

    index: int
    name: str
    quantity: str
    position: int
    variables: int
    constants: int


class ConstraintQuantity(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str
    kind: str
    """The framework's own word for how the quantity enters a solve. PyPSA's are
    ``capacity`` (a variable when extendable, else a constant), ``dispatch`` and
    ``input``; Calliope's are ``investment`` and ``dispatch``."""

    filter_keys: tuple[str, ...]


class ConstraintVocabulary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    quantities: tuple[ConstraintQuantity, ...] = ()
    filter_keys: tuple[str, ...] = ()
    """Every key any quantity takes, in the order first taken."""


@dataclass(frozen=True)
class ConstraintCheck:
    problems: tuple[ConstraintProblem, ...]
    quantities: tuple[QuantityMatchCount, ...]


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
