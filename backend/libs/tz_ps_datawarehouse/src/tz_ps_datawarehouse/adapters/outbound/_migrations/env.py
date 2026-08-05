"""Alembic's entry point, run by `alembic upgrade` and by `_sqlite_engine.migrate`.

Offline mode is deliberately absent: the store owns its own database file, so there
is no case for emitting SQL for someone else to apply.
"""

from __future__ import annotations

from alembic import context
from sqlalchemy import Connection, Engine
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import METADATA

target_metadata = METADATA


def run_migrations_online() -> None:
    connectable = config_connectable()
    if isinstance(connectable, Connection):
        _run(connectable)
        return
    with connectable.connect() as connection:
        _run(connection)
        connection.commit()


def config_connectable() -> Connection | Engine:
    """The caller passes a live connection through ``attributes``; the alembic CLI
    does not, and builds one from the url instead."""
    existing = context.config.attributes.get("connection")
    if existing is not None:
        assert isinstance(existing, Connection | Engine)
        return existing
    from sqlalchemy import engine_from_config, pool

    return engine_from_config(
        context.config.get_section(context.config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )


def _run(connection: Connection) -> None:
    # render_as_batch: SQLite cannot ALTER a column, so alembic rebuilds the table.
    context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


run_migrations_online()
