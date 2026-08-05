"""Turning a ``sqlite:///path`` url into an engine the job store can use: refusing the
urls SQLite cannot share, creating the file's parent, and refusing a database whose
jobs table predates the current schema.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, NamedTuple

from sqlalchemy import Engine, create_engine, event, inspect
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS

logger = logging.getLogger(__name__)

_BUSY_TIMEOUT_MS = 5000


class SqliteLocation(NamedTuple):
    url: URL
    path: Path


class PathlessSqliteUrlError(ValueError):
    """Raised by SqliteJobStore when the url has no file path, e.g. ``sqlite://``.

    That URL is SQLAlchemy's spelling for a database private to one connection, so
    a second thread or a second connection sees an empty, table-less database.
    """

    def __init__(self, url: str) -> None:
        super().__init__(f"{url!r} has no file path; SqliteJobStore requires sqlite:///<path>")
        self.url = url


class NonSqliteUrlError(ValueError):
    def __init__(self, url: str, backend: str) -> None:
        super().__init__(f"{url!r} is a {backend} url; SqliteJobStore requires sqlite:///<path>")
        self.url = url


class UnusableSqliteUrlError(ValueError):
    """Raised when SQLAlchemy itself rejects the url, parsing it or loading its driver."""

    def __init__(self, url: str, rejection: ArgumentError) -> None:
        super().__init__(f"{url!r} is not a usable sqlite url: {rejection}")
        self.url = url


class IncompatibleJobsSchemaError(RuntimeError):
    """Raised when the jobs table is missing a column the current schema declares.

    Column names only: a retyped column, a dropped constraint or a renamed table all
    pass. ``create_all`` emits CREATE TABLE IF NOT EXISTS, so an existing table of the
    wrong shape is left alone and every later query fails on the missing column.
    """

    def __init__(self, url: URL, missing_columns: list[str]) -> None:
        super().__init__(
            f"the jobs table in {url.database!r} is missing {', '.join(missing_columns)}; "
            f"it predates the current schema and has no migration path"
        )
        self.missing_columns = missing_columns


def build_engine(url: str) -> Engine:
    location = _locate(url)
    # The engine opens the file but not the directories above it.
    location.path.parent.mkdir(parents=True, exist_ok=True)
    engine = _connectable_engine(location.url)
    event.listen(engine, "connect", _apply_pragmas)
    return engine


def require_the_current_schema(engine: Engine) -> None:
    present = {column["name"] for column in inspect(engine).get_columns(JOBS.name)}
    missing = sorted({column.name for column in JOBS.columns} - present)
    if missing:
        log_and_raise(logger, IncompatibleJobsSchemaError(engine.url, missing))


def _locate(url: str) -> SqliteLocation:
    parsed = _parse(url)
    if parsed.get_backend_name() != "sqlite":
        log_and_raise(logger, NonSqliteUrlError(url, parsed.get_backend_name()))
    if not parsed.database:
        # SQLAlchemy reads a pathless url as a database private to one connection,
        # so a second thread would silently see an empty one.
        log_and_raise(logger, PathlessSqliteUrlError(url))
    return SqliteLocation(parsed, Path(parsed.database))


def _parse(url: str) -> URL:
    try:
        return make_url(url)
    except ArgumentError as rejection:
        log_and_raise(logger, UnusableSqliteUrlError(url, rejection), rejection)


def _connectable_engine(parsed: URL) -> Engine:
    # NoSuchModuleError subclasses ArgumentError, so an unloadable driver lands here.
    try:
        return create_engine(parsed, connect_args={"check_same_thread": False})
    except ArgumentError as rejection:
        log_and_raise(logger, UnusableSqliteUrlError(str(parsed), rejection), rejection)


def _apply_pragmas(connection: Any, _record: object) -> None:
    """WAL lets the solve thread write while a caller reads; the busy timeout
    absorbs the lock contention that follows."""
    cursor = connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
    cursor.close()
