"""The jobs schema is only ever created by the migrations in ``_migrations``; there is
no ``create_all`` anywhere.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import Any, NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, Engine, create_engine, event, inspect
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError, OperationalError

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS

logger = logging.getLogger(__name__)

_BUSY_TIMEOUT_MILLISECONDS = 5000
_MIGRATIONS = "_migrations"
_ALEMBIC_VERSION = "alembic_version"
_WAL = "wal"
_MEMORY_DATABASE = ":memory:"
_MEMORY_MODE = "memory"
_IO_ERROR_RETRY_SECONDS = 5.0
_IO_ERROR_POLL_SECONDS = 0.05
_SQLITE_IOERR = 10
# An extended result code carries its primary code in the low byte.
_PRIMARY_CODE_MASK = 0xFF


class SqliteLocation(NamedTuple):
    url: URL
    path: Path


class PathlessSqliteUrlError(ValueError):
    """``sqlite://`` and ``sqlite:///`` are SQLAlchemy's spelling for a database private
    to one connection, so a second thread or connection sees an empty, table-less one.
    """

    def __init__(self, url: str) -> None:
        super().__init__(f"{url!r} has no file path; SqliteRunStore requires sqlite:///<path>")
        self.url = url


class InMemorySqliteUrlError(ValueError):
    """SQLAlchemy pools an in-memory database per thread, so each one sees its own empty
    copy, and the database itself is gone once the last connection closes.
    """

    def __init__(self, url: str) -> None:
        super().__init__(
            f"{url!r} is an in-memory database; SqliteRunStore requires sqlite:///<path>"
        )
        self.url = url


class NonSqliteUrlError(ValueError):
    def __init__(self, url: str, backend: str) -> None:
        super().__init__(f"{url!r} is a {backend} url; SqliteRunStore requires sqlite:///<path>")
        self.url = url


class UnusableSqliteUrlError(ValueError):
    def __init__(self, url: str, rejection: ArgumentError) -> None:
        super().__init__(f"{url!r} is not a usable sqlite url: {rejection}")
        self.url = url


class UnmanagedJobsDatabaseError(RuntimeError):
    def __init__(self, url: URL) -> None:
        super().__init__(
            f"the jobs table in {url.database!r} predates schema migrations and cannot be "
            f"upgraded; delete the file and let it be recreated"
        )
        self.url = url


def build_engine(url: str) -> Engine:
    location = _parse_location(url)
    # The engine opens the file but not the directories above it.
    location.path.parent.mkdir(parents=True, exist_ok=True)
    engine = _build_connectable_engine(location.url)
    event.listen(engine, "connect", _apply_pragmas)
    return engine


def migrate(engine: Engine) -> None:
    _retry_on_io_error(lambda: _migrate_once(engine))


def build_migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _retry_on_io_error(work: Callable[[], None]) -> None:
    """A process killed mid-write does not release the database file straight away on
    Windows, so the first open after a crash can report an I/O error that the same open
    a moment later will not.
    """
    deadline = time.monotonic() + _IO_ERROR_RETRY_SECONDS
    while True:
        try:
            work()
            return
        except OperationalError as failure:
            if not _is_io_error(failure) or time.monotonic() >= deadline:
                raise
            time.sleep(_IO_ERROR_POLL_SECONDS)


def _is_io_error(failure: OperationalError) -> bool:
    code: object = getattr(failure.orig, "sqlite_errorcode", None)
    return isinstance(code, int) and code & _PRIMARY_CODE_MASK == _SQLITE_IOERR


def _migrate_once(engine: Engine) -> None:
    with engine.connect() as connection:
        _enable_wal(connection)
        # Takes the write lock before alembic reads alembic_version. pysqlite emits
        # BEGIN for DML only, so that read and the CREATE TABLE it decides on would
        # otherwise both run unlocked and every process would apply revision 0001.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        _validate_the_database_is_managed(connection, engine.url)
        _upgrade_to_head(connection)
        connection.commit()


def _validate_the_database_is_managed(connection: Connection, url: URL) -> None:
    tables = inspect(connection).get_table_names()
    if JOBS.name in tables and _ALEMBIC_VERSION not in tables:
        raise_logged(logger, UnmanagedJobsDatabaseError(url))


def _enable_wal(connection: Connection) -> None:
    """Persistent in the file, so it is written once here rather than per connection:
    the pragma wants exclusive access and SQLite refuses it outright, without consulting
    the busy timeout, while any other connection holds a lock. A loser is harmless, the
    winner having set the mode for the file.
    """
    if _read_journal_mode(connection) == _WAL:
        return
    with suppress(OperationalError):
        connection.exec_driver_sql(f"PRAGMA journal_mode={_WAL}")


def _read_journal_mode(connection: Connection) -> str:
    return str(connection.exec_driver_sql("PRAGMA journal_mode").scalar()).lower()


def _upgrade_to_head(connection: Connection) -> None:
    configuration = build_migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")


def _parse_location(url: str) -> SqliteLocation:
    parsed = _parse_url(url)
    if parsed.get_backend_name() != "sqlite":
        raise_logged(logger, NonSqliteUrlError(url, parsed.get_backend_name()))
    if not parsed.database:
        raise_logged(logger, PathlessSqliteUrlError(url))
    if _is_in_memory(parsed):
        raise_logged(logger, InMemorySqliteUrlError(url))
    return SqliteLocation(parsed, Path(parsed.database))


def _is_in_memory(parsed: URL) -> bool:
    # `?mode=memory&uri=true` is the second spelling: the path names a file that is
    # never created.
    return parsed.database == _MEMORY_DATABASE or parsed.query.get("mode") == _MEMORY_MODE


def _parse_url(url: str) -> URL:
    try:
        return make_url(url)
    except ArgumentError as rejection:
        raise_logged(logger, UnusableSqliteUrlError(url, rejection), rejection)


def _build_connectable_engine(parsed: URL) -> Engine:
    # NoSuchModuleError subclasses ArgumentError, so an unloadable driver lands here.
    try:
        return create_engine(parsed, connect_args={"check_same_thread": False})
    except ArgumentError as rejection:
        raise_logged(logger, UnusableSqliteUrlError(str(parsed), rejection), rejection)


def _apply_pragmas(connection: Any, _record: object) -> None:
    cursor = connection.cursor()
    cursor.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MILLISECONDS}")
    cursor.close()
