"""Logging setup for the warehouse backends, driven by the ``logging`` key
of TZ_PS_COMPOSER_CONFIG (see warehouse.py). Owns handler attachment for
the "tz_ps_datawarehouse" logger: the library itself only ever calls
logging.getLogger(__name__), never basicConfig()/addHandler().
"""

from __future__ import annotations

import logging
import logging.handlers
from pathlib import Path

from pydantic import BaseModel, ConfigDict, field_validator

_LOGGER_NAME = "tz_ps_datawarehouse"
_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
_LEVEL_NAMES = frozenset({"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"})


def _normalise_level(value: str) -> str:
    upper = value.upper()
    if upper not in _LEVEL_NAMES:
        raise ValueError(f"invalid logging level {value!r}; must be one of {sorted(_LEVEL_NAMES)}")
    return upper


class FileLoggingConfig(BaseModel):
    """Optional file-logging settings under ``logging.file``."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    path: str
    level: str = "INFO"

    @field_validator("level")
    @classmethod
    def _validate_level(cls, value: str) -> str:
        return _normalise_level(value)


class LoggingConfig(BaseModel):
    """The ``logging`` key of the warehouse config: console level plus an
    optional file handler."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    console_level: str = "WARNING"
    file: FileLoggingConfig | None = None

    @field_validator("console_level")
    @classmethod
    def _validate_console_level(cls, value: str) -> str:
        return _normalise_level(value)


_last_applied: LoggingConfig | None = None


def configure_logging(config: LoggingConfig | None) -> None:
    """Apply ``config`` (or its defaults, if None) to the warehouse logger.

    Idempotent: a call whose effective config matches the last-applied one
    is a no-op, so repeatedly resolving TZ_PS_COMPOSER_CONFIG (as
    ComposerWarehouse does on every property access) doesn't reopen the log
    file or rebuild handlers unless the config actually changed.
    """
    global _last_applied
    effective = config if config is not None else LoggingConfig()
    if effective == _last_applied:
        return

    logger = logging.getLogger(_LOGGER_NAME)
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        handler.close()
    logger.propagate = False
    logger.setLevel(logging.DEBUG)

    formatter = logging.Formatter(_FORMAT)

    console_handler = logging.StreamHandler()
    console_handler.setLevel(effective.console_level)
    console_handler.setFormatter(formatter)
    logger.addHandler(console_handler)

    if effective.file is not None:
        file_path = Path(effective.file.path).expanduser()
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.TimedRotatingFileHandler(
            file_path, when="midnight", encoding="utf-8"
        )
        file_handler.setLevel(effective.file.level)
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

    _last_applied = effective


def reset_for_tests() -> None:
    """Clear cached state and restore the logger to its pre-configure_logging
    default: a single NullHandler, propagation on, level unset.

    Test-only: the autouse fixture in tests/conftest.py calls this before
    and after every test so configure_logging's module-level cache and the
    "tz_ps_datawarehouse" logger's handlers never leak between tests. It must
    restore the NullHandler (rather than leaving the logger bare) because
    tz_ps_datawarehouse/__init__.py only attaches one once, at import time -
    the whole test suite (composer and datawarehouse tests alike) shares that
    same logger instance for the life of the process.
    """
    global _last_applied
    _last_applied = None
    logger = logging.getLogger(_LOGGER_NAME)
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        handler.close()
    logger.propagate = True
    logger.setLevel(logging.NOTSET)
    logger.addHandler(logging.NullHandler())
