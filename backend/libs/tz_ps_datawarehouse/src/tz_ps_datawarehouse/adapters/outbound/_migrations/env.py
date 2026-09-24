"""Alembic's entry point, run by `alembic upgrade` and by `_sqlite_engine.migrate`."""

from __future__ import annotations

from alembic import context
from sqlalchemy import Connection, Engine
from tz_ps_datawarehouse.adapters.outbound._sqlite_schema import METADATA

target_metadata = METADATA


def run_migrations_online() -> None:
    connectable = build_connectable()
    if isinstance(connectable, Connection):
        _apply_migrations(connectable)
        return
    with connectable.connect() as connection:
        _apply_migrations(connection)
        connection.commit()


def build_connectable() -> Connection | Engine:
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


def _apply_migrations(connection: Connection) -> None:
    # render_as_batch: SQLite cannot ALTER a column, so alembic rebuilds the table.
    context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


run_migrations_online()
