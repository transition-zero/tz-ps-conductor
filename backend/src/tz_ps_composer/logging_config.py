"""Owns handler attachment for the packages that log: each calls
logging.getLogger(__name__) and never basicConfig()/addHandler().

Every package that logs needs naming here. A package left out still logs, but to
Python's lastResort handler - bare stderr, no timestamp or level, and unaffected
by the configured levels - which reads as if it logged nothing.
"""

from __future__ import annotations

import importlib.metadata
import logging
import logging.handlers
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import ClassVar, override

from pydantic import BaseModel, ConfigDict, field_validator
from tz_ps_models import Config, NetworkFileWarning
from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP

_OWN_LOGGER_NAMES = (
    "tz_ps_datawarehouse",
    "tz_ps_composer",
    "tz_ps_runner",
    "tz_ps_durable_runner",
    "tz_ps_http",
)
FRAMEWORK_ENTRY_POINT_GROUP = "tz_ps_composer.frameworks"
SOLVER_ENTRY_POINT_GROUP = "tz_ps_runner.solvers"


def _list_logger_names() -> tuple[str, ...]:
    """The packages whose logs this configures.

    A framework, solver or file-loader package is found through its entry point rather
    than named here: nothing above that layer may name one, and reading the entry point
    metadata does not import it.
    """
    plugins = {
        entry_point.value.partition(":")[0].partition(".")[0]
        for group in (
            FRAMEWORK_ENTRY_POINT_GROUP,
            SOLVER_ENTRY_POINT_GROUP,
            FILE_LOADER_ENTRY_POINT_GROUP,
        )
        for entry_point in importlib.metadata.entry_points(group=group)
    }
    return (*_OWN_LOGGER_NAMES, *sorted(plugins))


_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
_LOG_FILE_DAYS_KEPT = 14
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


class LoggingConfig(Config):
    key: ClassVar[str] = "logging"

    model_config = ConfigDict(extra="forbid", frozen=True)

    console_level: str = "WARNING"
    file: FileLoggingConfig | None = None

    @field_validator("console_level")
    @classmethod
    def _validate_console_level(cls, value: str) -> str:
        return _normalise_level(value)


_last_applied: LoggingConfig | None = None
_lock = threading.Lock()


def configure_logging(config: LoggingConfig) -> None:
    """Idempotent: re-applying the same config does not reopen the log file.

    Locked because the caller is not: two cold-start threads could otherwise
    both pass the check and each attach a handler to the same file, so every
    record is written twice.
    """
    global _last_applied
    with _lock:
        effective = config
        if effective == _last_applied:
            return

        formatter = logging.Formatter(_FORMAT)

        console_handler = logging.StreamHandler()
        console_handler.setLevel(effective.console_level)
        console_handler.setFormatter(formatter)
        handlers: list[logging.Handler] = [console_handler]

        if effective.file is not None:
            file_path = Path(effective.file.path).expanduser()
            file_path.parent.mkdir(parents=True, exist_ok=True)
            # One handler shared by every logger: one per logger would open and
            # rotate the same file once per logger, every night.
            file_handler = logging.handlers.TimedRotatingFileHandler(
                file_path, when="midnight", backupCount=_LOG_FILE_DAYS_KEPT, encoding="utf-8"
            )
            file_handler.setLevel(effective.file.level)
            file_handler.setFormatter(formatter)
            handlers.append(file_handler)

        lowest_level = _calculate_lowest_level(effective)
        for name in _list_logger_names():
            logger = logging.getLogger(name)
            for handler in list(logger.handlers):
                logger.removeHandler(handler)
                handler.close()
            logger.propagate = False
            logger.setLevel(lowest_level)
            for handler in handlers:
                logger.addHandler(handler)

        _last_applied = effective


def configure_forwarded_logging(config: LoggingConfig) -> None:
    """For a process whose root logger hands every record to the process that started it:
    each package logger makes the records ``config`` would write and keeps no handler of its
    own, so nothing is written twice and no second process rotates the log file."""
    global _last_applied
    with _lock:
        for name in _list_logger_names():
            logger = logging.getLogger(name)
            for handler in list(logger.handlers):
                logger.removeHandler(handler)
                handler.close()
            logger.propagate = True
            logger.setLevel(_calculate_lowest_level(config))
        _last_applied = None


def _calculate_lowest_level(config: LoggingConfig) -> int:
    # Never above WARNING: an import's warning capture needs the record made even when
    # every handler drops it.
    names = [config.console_level] + ([config.file.level] if config.file is not None else [])
    return min(*(logging.getLevelNamesMapping()[name] for name in names), logging.WARNING)


class NetworkFileWarningHandler(logging.Handler):
    """Appends to ``warnings`` each warning a file reader logs on the thread that built it."""

    def __init__(self, warnings: list[NetworkFileWarning]) -> None:
        super().__init__(logging.WARNING)
        self._warnings = warnings
        # Another import, or a solve, may be logging on another thread at the same time.
        self._thread = threading.get_ident()

    @override
    def emit(self, record: logging.LogRecord) -> None:
        if record.thread != self._thread:
            return
        warning = NetworkFileWarning.find_in_log_record(record)
        if warning is not None:
            self._warnings.append(warning)


@contextmanager
def add_log_handler(handler: logging.Handler) -> Iterator[None]:
    """Hands ``handler`` every record once, for as long as the block runs: through the root,
    and directly from each package logger ``configure_logging`` stopped propagating.

    Each logger's handler list is replaced, never changed in place: ``Logger.callHandlers``
    walks it unlocked on other threads, and removing an entry in place shifts the next one
    out of that walk, so another import's handler would miss its record."""
    loggers = [logging.getLogger()]
    loggers += [
        logger for logger in map(logging.getLogger, _list_logger_names()) if not logger.propagate
    ]
    _replace_handlers(loggers, lambda handlers: [*handlers, handler])
    try:
        yield
    finally:
        _replace_handlers(loggers, lambda handlers: [h for h in handlers if h is not handler])


def _replace_handlers(
    loggers: list[logging.Logger],
    change: Callable[[list[logging.Handler]], list[logging.Handler]],
) -> None:
    # logging's own lock, so an addHandler or removeHandler elsewhere cannot land between
    # the copy and the rebind and be lost.
    with logging._lock:  # type: ignore[attr-defined]
        for logger in loggers:
            logger.handlers = change(logger.handlers)


def clear_logging_handlers() -> None:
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
    for name in _list_logger_names():
        logger = logging.getLogger(name)
        for handler in list(logger.handlers):
            logger.removeHandler(handler)
            handler.close()
        logger.propagate = True
        logger.setLevel(logging.NOTSET)
        logger.addHandler(logging.NullHandler())
