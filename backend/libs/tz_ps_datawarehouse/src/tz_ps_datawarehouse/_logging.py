from __future__ import annotations

import logging
from typing import NoReturn


def raise_logged(
    target_logger: logging.Logger, error: Exception, cause: Exception | None = None
) -> NoReturn:
    """A new raise site must route through here to get its DEBUG record. The boundary that
    answers the error logs it above DEBUG, once.

    Pass ``cause`` when wrapping another exception: this raise is outside the caller's
    ``except`` block, so ruff's B904 cannot see the missing ``from``.
    """
    target_logger.debug("%s", error)
    if cause is None:
        raise error
    raise error from cause
