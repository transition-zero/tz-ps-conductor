"""The migrations are the only way the jobs table is ever created or changed, so they
have to agree with the schema the adapter queries."""

from __future__ import annotations

import sqlite3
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
