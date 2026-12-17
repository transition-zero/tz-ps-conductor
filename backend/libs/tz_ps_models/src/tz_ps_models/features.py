from __future__ import annotations

from collections.abc import Mapping
from typing import Any

REQUIRES_KEY = "requires"

DIMENSIONS_FEATURE = "dimensions"

KNOWN_FEATURES = frozenset({DIMENSIONS_FEATURE})
"""Every document feature this build reads. A stored network that requires another is
refused, so a feature is added here only with the code that reads it."""


def list_unknown_features(document: Mapping[str, Any]) -> tuple[str, ...]:
    """The features ``document`` requires that this build does not know, in the order it
    lists them. A ``requires`` that is not a list of names answers none."""
    names = find_required_features(document)
    return tuple(feature for feature in names or () if feature not in KNOWN_FEATURES)


def find_required_features(document: Mapping[str, Any]) -> tuple[str, ...] | None:
    """None for a ``requires`` that is not a list of names. A document with no list
    requires nothing."""
    held = document.get(REQUIRES_KEY, ())
    if not isinstance(held, (list, tuple)):
        return None
    names = tuple(name for name in held if isinstance(name, str))
    return names if len(names) == len(held) else None
