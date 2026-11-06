from __future__ import annotations

from collections.abc import Callable, Mapping

from tests.acceptance.drivers.factory import Drivers
from tests.acceptance.support.alias import Aliases

StartOwnServer = Callable[[Mapping[str, str]], Drivers]


class Dsl:
    """A scenario tagged @own_server has no drivers until it starts its own server on a
    warehouse it names."""

    def __init__(
        self,
        aliases: Aliases,
        drivers: Drivers | None,
        start_own_server: StartOwnServer | None = None,
    ) -> None:
        self._aliases = aliases
        self._drivers = drivers
        self._start_own_server = start_own_server

    @property
    def drivers(self) -> Drivers:
        if self._drivers is None:
            raise RuntimeError("an @own_server scenario names its warehouse before anything else")
        return self._drivers

    def alias(self, name: str) -> str:
        return self._aliases.alias(name)

    def start_own_server(self, storage: Mapping[str, str]) -> None:
        if self._start_own_server is None:
            raise RuntimeError("only a scenario tagged @own_server starts its own server")
        self._drivers = self._start_own_server(storage)
