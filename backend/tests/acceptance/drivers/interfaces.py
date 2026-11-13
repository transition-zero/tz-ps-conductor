from __future__ import annotations

from typing import Protocol


class NetworkDriver(Protocol):
    pass


class ImportDriver(Protocol):
    pass


class RunDriver(Protocol):
    pass
