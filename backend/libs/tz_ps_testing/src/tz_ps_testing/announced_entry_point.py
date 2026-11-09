from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class AnnouncedEntryPoint:
    name: str
    value: str
    load: Callable[[], object]


def build_announced_entry_point(name: str, backend: type) -> AnnouncedEntryPoint:
    return AnnouncedEntryPoint(name=name, value=f"tests:{name}", load=lambda: backend)
