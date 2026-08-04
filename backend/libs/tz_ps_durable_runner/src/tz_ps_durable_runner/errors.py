"""Errors raised by the durable adapters. Library-private: no port contract
documents them, so they do not belong in tz_ps_ports."""

from __future__ import annotations


class DurableRuntimeNotLaunchedError(RuntimeError):
    """A workflow ran before ``launch()`` bound the worker it calls."""

    def __init__(self) -> None:
        super().__init__("the durable runtime was not launched; call launch() first")
