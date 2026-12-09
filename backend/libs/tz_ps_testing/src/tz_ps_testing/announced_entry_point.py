from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tz_ps_datawarehouse import WarehouseBackend


@dataclass(frozen=True)
class AnnouncedEntryPoint:
    name: str
    value: str
    load: Callable[[], object]


def build_announced_entry_point(name: str, backend: type[WarehouseBackend]) -> AnnouncedEntryPoint:
    return AnnouncedEntryPoint(name=name, value=f"tests:{name}", load=lambda: backend)
