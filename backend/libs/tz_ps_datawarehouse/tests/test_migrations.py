"""The migrations are the only way the jobs table is ever created or changed, so they
have to agree with the schema the adapter queries."""

from __future__ import annotations

import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import Engine, create_engine, inspect
from sqlalchemy.exc import OperationalError
from tz_ps_datawarehouse.adapters.outbound import _sqlite_engine
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import (
    UnmanagedJobsDatabaseError,
    build_engine,
    migrate,
)
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import METADATA
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_models import RunId

RUN = RunId("run-1")


def test_migrating_to_head_leaves_nothing_for_autogenerate_to_do(database_url: str) -> None:
    """Equivalent to `alembic revision --autogenerate` producing an empty upgrade: a
    column added to _sqlite_schema.py without a revision fails here."""
    engine = build_engine(database_url)
    migrate(engine)

    with engine.connect() as connection:
        difference = compare_metadata(MigrationContext.configure(connection), METADATA)

    assert difference == []


def test_a_fresh_database_is_stamped_at_head(database_url: str) -> None:
    engine = build_engine(database_url)
    migrate(engine)

    with engine.connect() as connection:
        assert MigrationContext.configure(connection).get_current_revision() is not None


def test_migrating_twice_is_a_no_op(database_url: str) -> None:
    store = SqliteRunStore(database_url)
    job_id = store.create_job(RUN)

    assert SqliteRunStore(database_url).job_exists(job_id)


def test_the_version_table_travels_with_the_jobs_table(database_url: str) -> None:
    SqliteRunStore(database_url)

    tables = inspect(create_engine(database_url)).get_table_names()
    assert {"alembic_version", "jobs"} <= set(tables)


def test_a_jobs_table_alembic_never_stamped_is_refused(tmp_path: Path) -> None:
    """A database written before migrations existed. Its shape cannot be inferred, so
    upgrading it would run the initial revision against a table already there."""
    path = tmp_path / "jobs.sqlite"
    sqlite3.connect(path).execute("CREATE TABLE jobs (job_id VARCHAR NOT NULL PRIMARY KEY)")

    with pytest.raises(UnmanagedJobsDatabaseError, match="predates schema migrations"):
        SqliteRunStore(f"sqlite:///{path}")


def test_concurrent_first_construction_migrates_once(database_url: str) -> None:
    """Cold start with several processes, and again on the first start after a deploy
    adding a revision. Each store builds its own engine, so they share no lock."""
    start = threading.Barrier(8)

    def construct() -> SqliteRunStore:
        start.wait()
        return SqliteRunStore(database_url)

    with ThreadPoolExecutor(max_workers=8) as pool:
        stores = [future.result() for future in [pool.submit(construct) for _ in range(8)]]

    engine = create_engine(database_url)
    with engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT count(*) FROM alembic_version").scalar() == 1
    assert stores[0].list() == []


def test_the_journal_mode_is_wal_after_a_contended_first_construction(
    database_url: str,
) -> None:
    start = threading.Barrier(8)

    def construct() -> None:
        start.wait()
        SqliteRunStore(database_url)

    with ThreadPoolExecutor(max_workers=8) as pool:
        for future in [pool.submit(construct) for _ in range(8)]:
            future.result()

    with create_engine(database_url).connect() as connection:
        assert connection.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal"


def test_a_connection_opens_against_a_locked_database_not_yet_in_wal(tmp_path: Path) -> None:
    """The cold-start condition: SQLite refuses the journal_mode pragma outright while
    another connection holds the write lock, without consulting the busy timeout, so
    connecting cannot be what sets it."""
    path = tmp_path / "jobs.sqlite"
    holder = create_engine(f"sqlite:///{path}").connect()
    holder.exec_driver_sql("BEGIN IMMEDIATE")
    holder.exec_driver_sql("CREATE TABLE placeholder (a INTEGER)")

    try:
        with build_engine(f"sqlite:///{path}").connect() as connection:
            assert connection.exec_driver_sql("SELECT 1").scalar() == 1
    finally:
        holder.rollback()
        holder.close()


def _disk_io_error() -> OperationalError:
    driver_error = sqlite3.OperationalError("disk I/O error")
    driver_error.sqlite_errorcode = sqlite3.SQLITE_IOERR
    return OperationalError("PRAGMA journal_mode", (), driver_error)


def test_a_disk_io_error_on_the_first_open_is_retried(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    """Restarting straight after a crash: on Windows the killed process has not yet
    released the file, and the open a moment later succeeds."""
    migrate_once = _sqlite_engine._migrate_once
    attempts: list[Engine] = []

    def fail_once(engine: Engine) -> None:
        attempts.append(engine)
        if len(attempts) == 1:
            raise _disk_io_error()
        migrate_once(engine)

    monkeypatch.setattr(_sqlite_engine, "_migrate_once", fail_once)

    assert SqliteRunStore(database_url).list_jobs() == []
    assert len(attempts) == 2


def test_a_disk_io_error_that_never_clears_is_raised(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    def always_fail(_engine: Engine) -> None:
        raise _disk_io_error()

    monkeypatch.setattr(_sqlite_engine, "_IO_ERROR_RETRY_SECONDS", 0.05)
    monkeypatch.setattr(_sqlite_engine, "_migrate_once", always_fail)

    with pytest.raises(OperationalError, match="disk I/O error"):
        SqliteRunStore(database_url)


def test_a_failure_that_is_not_a_disk_io_error_is_raised_at_once(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    attempts: list[Engine] = []

    def always_fail(engine: Engine) -> None:
        attempts.append(engine)
        raise OperationalError("BEGIN", (), sqlite3.OperationalError("database is locked"))

    monkeypatch.setattr(_sqlite_engine, "_migrate_once", always_fail)

    with pytest.raises(OperationalError, match="database is locked"):
        SqliteRunStore(database_url)
    assert len(attempts) == 1
