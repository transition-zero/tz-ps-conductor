from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class Sense(StrEnum):
    EQUAL = "=="
    LESS_EQUAL = "<="
    GREATER_EQUAL = ">="


@dataclass(frozen=True)
class Filter:
    """``key = value`` holds one value and ``key in (…)`` holds each, in the order written.
    ``position`` is where the key starts."""

    key: str
    values: tuple[str, ...]
    position: int


@dataclass(frozen=True)
class Quantity:
    """``sum(component_type[filters].attribute)``. The names are opaque here: the framework
    decides what each, and each filter key, means. ``position`` is where ``sum`` starts;
    each other position is where its name starts."""

    component_type: str
    filters: tuple[Filter, ...]
    attribute: str
    position: int
    component_type_position: int
    attribute_position: int

    @property
    def name(self) -> str:
        return f"{self.component_type}.{self.attribute}"


@dataclass(frozen=True)
class Term:
    coefficient: float
    quantity: Quantity


@dataclass(frozen=True)
class Constant:
    value: float


@dataclass(frozen=True)
class ParsedConstraint:
    left: tuple[Term | Constant, ...]
    sense: Sense
    right: tuple[Term | Constant, ...]


@dataclass(frozen=True)
class LinearConstraint:
    """``sum(terms) <sense> constant``. A quantity written twice stays two terms."""

    terms: tuple[Term, ...]
    sense: Sense
    constant: float


def normalise_constraint(parsed: ParsedConstraint) -> LinearConstraint:
    terms = [part for part in parsed.left if isinstance(part, Term)]
    terms += [
        Term(-part.coefficient, part.quantity) for part in parsed.right if isinstance(part, Term)
    ]
    constant = _calculate_constant_total(parsed.right) - _calculate_constant_total(parsed.left)
    return LinearConstraint(terms=tuple(terms), sense=parsed.sense, constant=constant)


def _calculate_constant_total(side: tuple[Term | Constant, ...]) -> float:
    return sum((part.value for part in side if isinstance(part, Constant)), 0.0)
