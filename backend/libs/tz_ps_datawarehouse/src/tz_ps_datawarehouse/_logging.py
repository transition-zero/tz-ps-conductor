from __future__ import annotations

import logging
from typing import NoReturn


def log_and_raise(
    target_logger: logging.Logger, exc: Exception, cause: Exception | None = None
) -> NoReturn:
    """A new raise site must route through here to get its WARNING record.

    Pass ``cause`` when wrapping another exception: this raise is outside the caller's
    ``except`` block, so ruff's B904 cannot see the missing ``from``.
    """
    target_logger.warning("%s", exc)
    if cause is None:
        raise exc
    raise exc from cause
