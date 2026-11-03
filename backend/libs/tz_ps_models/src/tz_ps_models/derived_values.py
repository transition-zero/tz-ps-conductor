from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from typing import Annotated, Any

from pydantic import ConfigDict, Field

from tz_ps_models.types import NamedModel, StorableText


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
