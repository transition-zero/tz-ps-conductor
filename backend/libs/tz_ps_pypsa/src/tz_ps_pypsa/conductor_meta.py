from __future__ import annotations

from collections.abc import Mapping
from typing import Any

CONDUCTOR_META_KEY = "conductor"
# What a file exported before the rename holds the same under.
_BEFORE_THE_RENAME = "composer"


def find_conductor_meta(meta: Any) -> tuple[str, Any] | None:
    """The key and value of the entry of ``meta`` that is Conductor's. ``conductor`` wins
    when a file holds both keys."""
    if not isinstance(meta, Mapping):
        return None
    for key in (CONDUCTOR_META_KEY, _BEFORE_THE_RENAME):
        if key in meta:
            return key, meta[key]
    return None
