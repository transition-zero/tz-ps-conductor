"""How a held value is classified, shared by everything that holds one.

A component and a network both hold a bag of attribute-to-value pairs and both
split it the same way: a scalar is metadata, an ordered sequence is a series and
belongs in a ``Parameter``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, TypeAlias, TypeGuard

from tz_ps_models.parameter import _finite_or_sentinel
from tz_ps_models.types import ExtendedFloat

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str


def is_series_value(value: Any) -> TypeGuard[list[Any] | tuple[Any, ...]]:
    """A string or bytes is a scalar, never a series."""
    return isinstance(value, (list, tuple)) and not isinstance(value, (str, bytes))


def is_metadata_value(value: Any) -> bool:
    return isinstance(value, (bool, int, float, str))


def coerce_series(value: Sequence[Any]) -> tuple[ExtendedFloat, ...]:
    return tuple(_finite_or_sentinel(item) for item in value)
