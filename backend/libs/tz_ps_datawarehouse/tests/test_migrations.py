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
from sqlalchemy import create_engine, inspect
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import (
    UnmanagedJobsDatabaseError,
    build_engine,
    migrate,
)
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import METADATA
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore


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
    store = SqliteJobStore(database_url)
    job_id = store.create().job_id

    assert SqliteJobStore(database_url).get(job_id) is not None


def test_the_version_table_travels_with_the_jobs_table(database_url: str) -> None:
    SqliteJobStore(database_url)

    tables = inspect(create_engine(database_url)).get_table_names()
    assert {"alembic_version", "jobs"} <= set(tables)


def test_a_jobs_table_alembic_never_stamped_is_refused(tmp_path: Path) -> None:
    """A database written before migrations existed. Its shape cannot be inferred, so
    upgrading it would run the initial revision against a table already there."""
    path = tmp_path / "jobs.sqlite"
    sqlite3.connect(path).execute("CREATE TABLE jobs (job_id VARCHAR NOT NULL PRIMARY KEY)")

    with pytest.raises(UnmanagedJobsDatabaseError, match="predates schema migrations"):
        SqliteJobStore(f"sqlite:///{path}")


def test_concurrent_first_construction_migrates_once(database_url: str) -> None:
    """Cold start with several processes, and again on the first start after a deploy
    adding a revision. Each store builds its own engine, so they share no lock."""
    start = threading.Barrier(8)

    def construct() -> SqliteJobStore:
        start.wait()
        return SqliteJobStore(database_url)

    with ThreadPoolExecutor(max_workers=8) as pool:
        stores = [future.result() for future in [pool.submit(construct) for _ in range(8)]]

    engine = create_engine(database_url)
    with engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT count(*) FROM alembic_version").scalar() == 1
    assert stores[0].list_jobs() == []


def test_the_journal_mode_is_wal_after_a_contended_first_construction(
    database_url: str,
) -> None:
    """SQLite refuses the journal_mode pragma outright while another connection holds a
    lock, without consulting the busy timeout, so it cannot run on every connect."""
    start = threading.Barrier(8)

    def construct() -> None:
        start.wait()
        SqliteJobStore(database_url)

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
