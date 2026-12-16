from __future__ import annotations

from collections.abc import Mapping
from typing import Any

REQUIRES_KEY = "requires"

DIMENSIONS_FEATURE = "dimensions"

KNOWN_FEATURES = frozenset({DIMENSIONS_FEATURE})
"""Every document feature this build reads. A stored network that requires another is
refused, so a feature is added here only with the code that reads it."""


def find_unknown_features(document: Mapping[str, Any]) -> tuple[str, ...]:
    """The features ``document`` requires that this build does not know, in the order it
    lists them. A list that is not a list of names answers none: ``validate_requires``
    refuses it."""
    names = _find_names(document.get(REQUIRES_KEY))
    return tuple(feature for feature in names or () if feature not in KNOWN_FEATURES)


def validate_requires(document: Mapping[str, Any]) -> None:
    """Raises ValueError for a ``requires`` that is not a list of feature names."""
    if REQUIRES_KEY in document and _find_names(document[REQUIRES_KEY]) is None:
        raise ValueError(f"{REQUIRES_KEY} must be a list of feature names")


def _find_names(held: object) -> tuple[str, ...] | None:
    if not isinstance(held, (list, tuple)):
        return None
    names = tuple(name for name in held if isinstance(name, str))
    return names if len(names) == len(held) else None
