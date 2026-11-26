"""Holds the sqlite run store at an earlier migration revision, so a test can write the
rows that revision had.
"""

from __future__ import annotations

from alembic import command
from sqlalchemy import Engine
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config


def migrate_run_store_to(engine: Engine, revision: str) -> None:
    """The caller owns the engine, so one engine serves the migration and the rows after
    it."""
    # The migration environment takes an engine through `attributes`, not a `sqlalchemy.url`
    # string: a url string reaches ConfigParser, which reads a `%` as an interpolation, and
    # SQLAlchemy, which ends the database name at a `?`.
    configuration = build_migration_config()
    configuration.attributes["connection"] = engine
    command.upgrade(configuration, revision)
