"""A network's id counters, which no write lowers.

A restore writes an older version's document on top of the current one, so its counters
are the older version's. Taking the larger of each keeps a framework from giving an id a
discarded later version already gave."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

ID_COUNTERS_KEY = "id_counters"


def build_document_with_held_counters(
    document: dict[str, Any], held: Mapping[str, Any]
) -> dict[str, Any]:
    """``document`` with each counter raised to ``held``'s, where ``held`` is the current
    version's stored document."""
    incoming: dict[str, int] = dict(document.get(ID_COUNTERS_KEY) or {})
    current: Mapping[str, int] = held.get(ID_COUNTERS_KEY) or {}
    merged = {space: max(incoming.get(space, value), value) for space, value in current.items()}
    counters = {**incoming, **merged}
    if not counters:
        return document
    return {**document, ID_COUNTERS_KEY: dict(sorted(counters.items()))}
