"""Alembic's entry point, run by `_postgresql_engine.migrate_to_head` and by
`alembic -n postgresql -x url=postgresql+asyncpg://... revision --autogenerate`."""

from __future__ import annotations

import asyncio

from alembic import context
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool
from tz_ps_datawarehouse.adapters.outbound._postgresql_schema import METADATA

target_metadata = METADATA


def run_migrations_online() -> None:
    existing = context.config.attributes.get("connection")
    if existing is not None:
        assert isinstance(existing, Connection)
        _apply_migrations(existing)
        return
    asyncio.run(_apply_migrations_at_the_given_url())


async def _apply_migrations_at_the_given_url() -> None:
    engine = create_async_engine(
        context.get_x_argument(as_dictionary=True)["url"], poolclass=NullPool
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(_apply_migrations)
    finally:
        await engine.dispose()


def _apply_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


run_migrations_online()
