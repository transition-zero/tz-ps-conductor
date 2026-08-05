"""Errors raised by the durable adapters. Library-private: no port contract
documents them, so they do not belong in tz_ps_ports."""

from __future__ import annotations


class DurableRuntimeNotLaunchedError(RuntimeError):
    def __init__(self) -> None:
        super().__init__("the durable runtime was not launched; call launch() first")


class SystemDatabaseMismatchError(RuntimeError):
    def __init__(self, launched_url: str | None, requested_url: str) -> None:
        super().__init__(
            f"the durable runtime is already launched against {launched_url!r} and "
            f"cannot be relaunched against {requested_url!r}; call shutdown() first"
        )
