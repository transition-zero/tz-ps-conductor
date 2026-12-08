"""Owns handler attachment for the packages that log: each takes a logger under its
package's name and adds no handler beyond the NullHandler in its __init__.

Every package that logs needs naming here. A package left out reaches the handlers only
through the root, at WARNING and above.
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
from tz_ps_ports import (
    LIBRARY_LOGGER_ENTRY_POINT_GROUP,
    NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
    build_log_context,
)

_OWN_LOGGER_NAMES = (
    "tz_ps_datawarehouse",
    "tz_ps_expressions",
    "tz_ps_conductor",
    "tz_ps_runner",
    "tz_ps_durable_runner",
    "tz_ps_http",
    "tz_ps_workflow",
    "tz_ps_app",
)
_THIRD_PARTY_LOGGER_NAMES = (
    "uvicorn",
    "uvicorn.error",
    "uvicorn.access",
    "dbos",
    "alembic",
    "httpx",
)
# sqlalchemy's INFO is every SQL statement.
_WARNING_ONLY_LOGGER_NAMES = ("sqlalchemy",)
FRAMEWORK_ENTRY_POINT_GROUP = "tz_ps_conductor.frameworks"
SOLVER_ENTRY_POINT_GROUP = "tz_ps_runner.solvers"


def _list_logger_names() -> tuple[str, ...]:
    """The packages whose logs this configures.

    A framework, solver or file package is found through its entry point rather
    than named here: nothing above that layer may name one, and reading the entry point
    metadata does not import it.
    """
    plugins = {
        entry_point.value.partition(":")[0].partition(".")[0]
        for group in (
            FRAMEWORK_ENTRY_POINT_GROUP,
            SOLVER_ENTRY_POINT_GROUP,
            NETWORK_FILE_FORMAT_ENTRY_POINT_GROUP,
        )
        for entry_point in importlib.metadata.entry_points(group=group)
    }
    return (*_OWN_LOGGER_NAMES, *sorted(plugins))


def _list_library_logger_names() -> tuple[str, ...]:
    declared = importlib.metadata.entry_points(group=LIBRARY_LOGGER_ENTRY_POINT_GROUP)
    return tuple(sorted({entry_point.value for entry_point in declared}))


def _list_warning_only_logger_names() -> tuple[str, ...]:
    return (*_list_library_logger_names(), *_WARNING_ONLY_LOGGER_NAMES)


_FORMAT = "%(asctime)s %(levelname)s %(name)s%(context)s %(message)s"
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

    # None: the composition root puts the file under the storage root, and
    # configure_logging, given none, writes no file.
    path: str | None = None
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
_export_handler: logging.Handler | None = None
_root_handlers: list[logging.Handler] = []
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
        context = _LogContextFilter()

        console_handler = logging.StreamHandler()
        console_handler.setLevel(effective.console_level)
        console_handler.setFormatter(formatter)
        console_handler.addFilter(context)
        handlers: list[logging.Handler] = [console_handler]

        file = effective.file
        if file is not None and file.path is not None:
            file_path = Path(file.path).expanduser()
            file_path.parent.mkdir(parents=True, exist_ok=True)
            # One handler shared by every logger: one per logger would open and
            # rotate the same file once per logger, every night.
            file_handler = logging.handlers.TimedRotatingFileHandler(
                file_path, when="midnight", backupCount=_LOG_FILE_DAYS_KEPT, encoding="utf-8"
            )
            file_handler.setLevel(file.level)
            file_handler.setFormatter(formatter)
            file_handler.addFilter(context)
            handlers.append(file_handler)

        if _export_handler is not None:
            _export_handler.setLevel(_calculate_export_level(effective))
            handlers.append(_export_handler)

        lowest_level = _calculate_lowest_level(effective)
        for name in (*_list_logger_names(), *_THIRD_PARTY_LOGGER_NAMES):
            _set_handlers(logging.getLogger(name), handlers, lowest_level)
        for name in _list_warning_only_logger_names():
            _set_handlers(logging.getLogger(name), handlers, logging.WARNING)
        _set_root_handlers(handlers)

        _last_applied = effective


def configure_log_export(handler: logging.Handler | None) -> None:
    """Puts ``handler`` beside the console and the file on every logger
    ``configure_logging`` sets up, at the file's level, now and at each later
    ``configure_logging``. ``None`` takes the previous one off."""
    global _export_handler
    with _lock:
        previous, _export_handler = _export_handler, handler
        if _last_applied is None:
            return
        if handler is not None:
            handler.setLevel(_calculate_export_level(_last_applied))
        added = [] if handler is None else [handler]
        loggers = [
            logging.getLogger(name)
            for name in (
                *_list_logger_names(),
                *_THIRD_PARTY_LOGGER_NAMES,
                *_list_warning_only_logger_names(),
            )
        ]
        _replace_handlers(
            [*loggers, logging.getLogger()],
            lambda handlers: [h for h in handlers if h is not previous] + added,
        )
        _root_handlers[:] = [h for h in _root_handlers if h is not previous] + added


def _find_file(config: LoggingConfig) -> FileLoggingConfig | None:
    return None if config.file is None or config.file.path is None else config.file


def _calculate_export_level(config: LoggingConfig) -> str:
    # With the file off, the console's level, which the loggers' levels already let through.
    file = _find_file(config)
    return config.console_level if file is None else file.level


def _set_handlers(logger: logging.Logger, handlers: list[logging.Handler], level: int) -> None:
    _remove_handlers(logger)
    logger.propagate = False
    logger.setLevel(level)
    for handler in handlers:
        logger.addHandler(handler)


def _remove_handlers(logger: logging.Logger) -> None:
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        handler.close()


def _set_root_handlers(handlers: list[logging.Handler]) -> None:
    """The root takes every logger no package routes, and its handlers make the
    ``logging.basicConfig`` that ``pypsa.Network()`` calls do nothing. A caller's own root
    handlers stay. Its floor keeps a library nobody declared from filling the file."""
    root = logging.getLogger()
    _remove_root_handlers()
    root.setLevel(logging.WARNING)
    for handler in handlers:
        root.addHandler(handler)
    _root_handlers[:] = handlers


def _remove_root_handlers() -> None:
    root = logging.getLogger()
    for handler in _root_handlers:
        root.removeHandler(handler)
    _root_handlers.clear()


def configure_forwarded_logging(
    config: LoggingConfig, write_log_record: Callable[[logging.LogRecord], None]
) -> None:
    """For a process that hands every record to the process that started it, through
    ``write_log_record`` on its root logger: each package logger makes the records
    ``config`` would write and keeps no handler of its own, so nothing is written twice and
    no second process rotates the log file."""
    global _last_applied
    with _lock:
        for name in _list_logger_names():
            logger = logging.getLogger(name)
            _remove_handlers(logger)
            logger.propagate = True
            logger.setLevel(_calculate_lowest_level(config))
        root = logging.getLogger()
        _remove_root_handlers()
        _remove_forwarding_handlers(root)
        root.addHandler(_ForwardingHandler(write_log_record, _list_library_logger_names()))
        _last_applied = None


class _LogContextFilter(logging.Filter):
    """Puts the ids of ``set_log_context`` on a record as ``context``, and then the place a
    file reader's warning names, which its message leaves out. A record forwarded from a
    solve process already holds the context it was made in, and keeps it."""

    @override
    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "context"):
            ids = " ".join(f"{name}={value}" for name, value in build_log_context().items())
            warning = NetworkFileWarning.find_in_log_record(record)
            place = f" {warning.location}:" if warning is not None else ""
            record.context = (f" [{ids}]" if ids else "") + place
        return True


class _SolveLibraryFloor(logging.Filter):
    """The process that started this one handles a forwarded record without checking its
    logger's level, so only this drops a library's records below WARNING."""

    def __init__(self, library_logger_names: tuple[str, ...]) -> None:
        super().__init__()
        self._library_logger_names = library_logger_names

    @override
    def filter(self, record: logging.LogRecord) -> bool:
        return record.levelno >= logging.WARNING or not any(
            record.name == name or record.name.startswith(f"{name}.")
            for name in self._library_logger_names
        )


class _ForwardingHandler(logging.Handler):
    def __init__(
        self,
        write_log_record: Callable[[logging.LogRecord], None],
        library_logger_names: tuple[str, ...],
    ) -> None:
        super().__init__()
        self._write_log_record = write_log_record
        self.addFilter(_SolveLibraryFloor(library_logger_names))
        self.addFilter(_LogContextFilter())

    @override
    def emit(self, record: logging.LogRecord) -> None:
        try:
            self._write_log_record(record)
        except Exception:
            self.handleError(record)


def _remove_forwarding_handlers(logger: logging.Logger) -> None:
    for handler in list(logger.handlers):
        if isinstance(handler, _ForwardingHandler):
            logger.removeHandler(handler)


def _calculate_lowest_level(config: LoggingConfig) -> int:
    # Never above WARNING: an import's warning capture needs the record made even when
    # every handler drops it.
    file = _find_file(config)
    names = [config.console_level] + ([file.level] if file is not None else [])
    return min(*(logging.getLevelNamesMapping()[name] for name in names), logging.WARNING)


class NetworkFileWarningHandler(logging.Handler):
    """Appends to ``warnings`` the first ``max_kept`` warnings a file reader logs on the
    thread that built it, all of them when it is ``None``, and counts the rest in ``dropped``."""

    def __init__(self, warnings: list[NetworkFileWarning], max_kept: int | None = None) -> None:
        super().__init__(logging.WARNING)
        self._warnings = warnings
        self._max_kept = max_kept
        self.dropped = 0
        # Another import, or a solve, may be logging on another thread at the same time.
        self._thread = threading.get_ident()

    @override
    def emit(self, record: logging.LogRecord) -> None:
        if record.thread != self._thread:
            return
        warning = NetworkFileWarning.find_in_log_record(record)
        if warning is None:
            return
        if self._max_kept is None or len(self._warnings) < self._max_kept:
            self._warnings.append(warning)
        else:
            self.dropped += 1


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
    """Clear cached state and restore each package logger to its pre-configure_logging
    default: a single NullHandler, propagation on, level unset. A third-party logger
    it routes is left bare, and the root loses a forwarding handler.

    Test-only: autouse fixtures call this so configure_logging's module-level cache and
    the loggers' handlers never leak between tests. It must restore the NullHandler
    (rather than leaving the logger bare) because each package's __init__ attaches
    one only once, at import time - the whole test suite shares those logger
    instances for the life of the process.
    """
    global _last_applied
    _last_applied = None
    for name in _list_logger_names():
        logger = logging.getLogger(name)
        _remove_handlers(logger)
        logger.propagate = True
        logger.setLevel(logging.NOTSET)
        logger.addHandler(logging.NullHandler())
    _remove_root_handlers()
    _remove_forwarding_handlers(logging.getLogger())
    for name in (*_THIRD_PARTY_LOGGER_NAMES, *_list_warning_only_logger_names()):
        logger = logging.getLogger(name)
        _remove_handlers(logger)
        logger.propagate = True
        logger.setLevel(logging.NOTSET)
