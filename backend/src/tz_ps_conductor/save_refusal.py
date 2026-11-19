from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Final

from tz_ps_conductor.errors import NetworkSaveRefusedError

_REASON: Final[ContextVar[str | None]] = ContextVar("tz_ps_conductor_save_refusal", default=None)


@contextmanager
def set_save_refusal(reason: str | None) -> Iterator[None]:
    """Refuse every network save inside the block, naming ``reason``; a ``None`` lifts a
    refusal that is already set, for the block.

    The slot is a context variable, so the refusal reaches work that carries the context,
    such as ``asyncio.to_thread`` and ``contextvars.copy_context``. A bare
    ``threading.Thread`` started inside the block does not inherit it.
    """
    token = _REASON.set(reason)
    try:
        yield
    finally:
        _REASON.reset(token)


def validate_save_is_allowed() -> None:
    reason = _REASON.get()
    if reason is not None:
        raise NetworkSaveRefusedError(reason)
