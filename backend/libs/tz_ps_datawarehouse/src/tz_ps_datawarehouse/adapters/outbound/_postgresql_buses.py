"""Which buses a version holds, as the one value an index can match exactly."""

from __future__ import annotations

import hashlib
from collections.abc import Iterable, Mapping
from typing import Any

BUS = "Bus"


def hash_bus_set(names: Iterable[str]) -> bytes:
    """Each name ends in a NUL, which no PostgreSQL text holds, so no two sets share an
    encoding."""
    encoded = b"".join(name.encode("utf-8") + b"\0" for name in sorted(set(names)))
    return hashlib.sha256(encoded).digest()


def hash_document_bus_set(document: Mapping[str, Any]) -> bytes:
    bodies = document.get("components") or ()
    return hash_bus_set(body["name"] for body in bodies if body["component_type"] == BUS)
