from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import TYPE_CHECKING, Annotated, Any

from pydantic import ConfigDict, Field
from tz_ps_expressions import (
    Cells,
    ConstraintCheckError,
    ConstraintSyntaxError,
    parse_derived_value,
    validate_derived_measures,
)

from tz_ps_models.constraints import ConstraintProblem
from tz_ps_models.types import NamedModel, StorableText

if TYPE_CHECKING:
    from tz_ps_models.network import NetworkRecord


class DerivedValue(NamedModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    expression: Annotated[StorableText, Field(min_length=1)]
    unit: StorableText = ""
    """A free-text label, never checked or converted."""

    description: StorableText = ""


def normalise_derived_values(value: Any) -> tuple[DerivedValue, ...]:
    """Raises ValueError for a name held twice, ignoring case."""
    derived_values = tuple(
        item if isinstance(item, DerivedValue) else DerivedValue.model_validate(item)
        for item in (value or ())
    )
    validate_distinct_derived_value_names(held.name for held in derived_values)
    return derived_values


def validate_distinct_derived_value_names(names: Iterable[str]) -> None:
    held = list(names)
    counts = Counter(name.lower() for name in held)
    repeated = sorted({name for name in held if counts[name.lower()] > 1})
    if repeated:
        raise ValueError(f"derived value names are not unique: {repeated}")


def build_document_with_derived_values(
    document: Mapping[str, Any], derived_values: Sequence[DerivedValue]
) -> dict[str, Any]:
    """Raises ValueError for a name held twice. The document keeps its results."""
    return {
        **document,
        "derived_values": serialize_derived_values(normalise_derived_values(derived_values)),
    }


def serialize_derived_values(derived_values: Sequence[DerivedValue]) -> list[dict[str, Any]]:
    return [held.model_dump() for held in derived_values]


def list_derived_syntax_problems(
    derived_values: Sequence[DerivedValue], framework_name: str
) -> list[ConstraintProblem]:
    """What the shared grammar refuses, and each measure ``framework_name`` does not
    provide. A ``ConstraintProblem``'s index and name are the derived value's."""
    problems = []
    for index, held in enumerate(derived_values):
        try:
            validate_derived_measures(parse_derived_value(held.expression), framework_name)
        except (ConstraintSyntaxError, ConstraintCheckError) as refusal:
            problems.append(
                ConstraintProblem(index, held.name, refusal.message, refusal.position, refusal.end)
            )
    return problems


@dataclass(frozen=True)
class DerivedValueResult:
    """One derived value worked out from a version's results: its cells, or the problem
    that left it with none."""

    derived_value: DerivedValue
    cells: Cells | None
    problem: ConstraintProblem | None = None


@dataclass(frozen=True)
class DerivedValueResults:
    record: NetworkRecord
    """The version whose results were read."""

    results: tuple[DerivedValueResult, ...]


class ExpressionMode(StrEnum):
    CONSTRAINT = "constraint"
    DERIVED = "derived"


@dataclass(frozen=True)
class ReferencePreview:
    """What one reference in an expression reads on a network: the components it matches,
    and the first values of what it names where its mode can read them."""

    record: NetworkRecord
    """The version read."""
    matched: int
    components: tuple[tuple[str, str], ...]
    """The first matched components, each as its type and name."""
    timestep_count: int
    """How many of the first timesteps ``cells`` holds."""
    cells: Cells | None = None
    problem: ConstraintProblem | None = None
