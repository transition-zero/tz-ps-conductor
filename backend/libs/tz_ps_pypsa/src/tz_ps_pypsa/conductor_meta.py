from __future__ import annotations

from collections.abc import Mapping
from typing import Any

CONDUCTOR_META_KEY = "conductor"


def find_conductor_meta(meta: Any) -> tuple[str, Any] | None:
    """The key and value of the entry of ``meta`` that is Conductor's."""
    if isinstance(meta, Mapping) and CONDUCTOR_META_KEY in meta:
        return CONDUCTOR_META_KEY, meta[CONDUCTOR_META_KEY]
    return None
