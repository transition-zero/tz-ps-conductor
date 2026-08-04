from __future__ import annotations

import logging
from typing import NoReturn


def log_and_raise(target_logger: logging.Logger, exc: Exception) -> NoReturn:
    """A new raise site must route through here to get its WARNING record."""
    target_logger.warning("%s", exc)
    raise exc
