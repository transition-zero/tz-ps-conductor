from __future__ import annotations

from collections.abc import Mapping
from typing import Any

CONDUCTOR_META_KEY = "conductor"


def find_conductor_meta(meta: Any) -> tuple[str, Any] | None:
    if isinstance(meta, Mapping) and CONDUCTOR_META_KEY in meta:
        return CONDUCTOR_META_KEY, meta[CONDUCTOR_META_KEY]
    return None


def find_conductor_block(meta: Any) -> Mapping[str, Any] | None:
    """The block as an object. None when the file holds no block, or when the block is not
    an object.

    ``constraint_import`` is the one reader that reports a block of the wrong shape, so a
    second reader does not report it again."""
    found = find_conductor_meta(meta)
    if found is None or not isinstance(found[1], Mapping):
        return None
    return found[1]
