"""Turning a ``sqlite:///path`` url into an engine the job store can use: refusing the
urls SQLite cannot share, creating the file's parent, and running the migrations in
``_migrations`` so the schema is never created any other way.
"""

from __future__ import annotations

import logging
from contextlib import suppress
from pathlib import Path
from typing import Any, NamedTuple

from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, Engine, create_engine, event, inspect
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError, OperationalError

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import JOBS

logger = logging.getLogger(__name__)

_BUSY_TIMEOUT_MS = 5000
_MIGRATIONS = "_migrations"
_ALEMBIC_VERSION = "alembic_version"
_WAL = "wal"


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


class UnmanagedJobsDatabaseError(RuntimeError):
    """Raised when a jobs table exists that alembic has no version row for.

    Only a database written before migrations existed looks like this, and its shape
    cannot be inferred, so upgrading it would run the initial revision against a table
    that is already there.
    """

    def __init__(self, url: URL) -> None:
        super().__init__(
            f"the jobs table in {url.database!r} predates schema migrations and cannot be "
            f"upgraded; delete the file and let it be recreated"
        )
        self.url = url


def build_engine(url: str) -> Engine:
    location = _locate(url)
    # The engine opens the file but not the directories above it.
    location.path.parent.mkdir(parents=True, exist_ok=True)
    engine = _connectable_engine(location.url)
    event.listen(engine, "connect", _apply_pragmas)
    return engine


def migrate(engine: Engine) -> None:
    """Bring the database up to the newest revision, creating it if it is empty."""
    with engine.connect() as connection:
        _enable_wal(connection)
        # Takes the write lock before alembic reads alembic_version. pysqlite emits
        # BEGIN for DML only, so that read and the CREATE TABLE it decides on would
        # otherwise both run unlocked and every process would apply revision 0001.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        _refuse_an_unmanaged_database(connection, engine.url)
        _upgrade_to_head(connection)
        connection.commit()


def migration_config() -> Config:
    configuration = Config()
    configuration.set_main_option("script_location", str(Path(__file__).parent / _MIGRATIONS))
    return configuration


def _refuse_an_unmanaged_database(connection: Connection, url: URL) -> None:
    tables = inspect(connection).get_table_names()
    if JOBS.name in tables and _ALEMBIC_VERSION not in tables:
        log_and_raise(logger, UnmanagedJobsDatabaseError(url))


def _enable_wal(connection: Connection) -> None:
    """Persistent in the file, so it is written once here rather than per connection:
    the pragma wants exclusive access and SQLite refuses it outright, without consulting
    the busy timeout, while any other connection holds a lock. A loser is harmless, the
    winner having set the mode for the file.
    """
    if _journal_mode(connection) == _WAL:
        return
    with suppress(OperationalError):
        connection.exec_driver_sql(f"PRAGMA journal_mode={_WAL}")


def _journal_mode(connection: Connection) -> str:
    return str(connection.exec_driver_sql("PRAGMA journal_mode").scalar()).lower()


def _upgrade_to_head(connection: Connection) -> None:
    configuration = migration_config()
    configuration.attributes["connection"] = connection
    command.upgrade(configuration, "head")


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
    """The busy timeout is per connection, unlike the journal mode _enable_wal sets."""
    cursor = connection.cursor()
    cursor.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
    cursor.close()
