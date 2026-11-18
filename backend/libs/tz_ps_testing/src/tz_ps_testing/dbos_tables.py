"""The queries the tests run against DBOS's own system tables.

The table and column names here come from ``dbos/_schemas/system_database.py``, which DBOS
keeps private, so the next major version of the ``dbos>=3,<4`` pin is where they break. No
other module names them.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from typing import Any

from sqlalchemy import create_engine, make_url, text
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool
from sqlalchemy.sql.elements import TextClause

_WORKFLOW_STATUS_TABLE = "workflow_status"
_WORKFLOW_ID_COLUMN = "workflow_uuid"
# DBOS keeps its system tables in this schema, and in no schema at all on SQLite.
_SYSTEM_SCHEMA = "dbos"
_ANOTHER_EXECUTOR_ID = "another"


def list_dbos_workflow_names(url: str) -> list[str]:
    return list(_read_scalars(url, text(f"SELECT name FROM {_qualify_workflow_status(url)}")))


def move_workflow_to_another_executor(url: str, workflow_id: str) -> None:
    """Hands the workflow to an executor id nothing answers to, as if another process,
    live or stopped, ran it."""
    statement = text(
        f"UPDATE {_qualify_workflow_status(url)} SET executor_id = :executor_id "
        f"WHERE {_WORKFLOW_ID_COLUMN} = :workflow_id"
    )
    _execute(url, statement, {"executor_id": _ANOTHER_EXECUTOR_ID, "workflow_id": workflow_id})


def _qualify_workflow_status(url: str) -> str:
    if make_url(url).get_backend_name() == "sqlite":
        return _WORKFLOW_STATUS_TABLE
    return f"{_SYSTEM_SCHEMA}.{_WORKFLOW_STATUS_TABLE}"


def _read_scalars(url: str, statement: TextClause) -> Sequence[Any]:
    if _is_async(url):
        return asyncio.run(_read_scalars_asynchronously(url, statement))
    with create_engine(url).begin() as connection:
        return connection.execute(statement).scalars().all()


def _execute(url: str, statement: TextClause, parameters: Mapping[str, Any]) -> None:
    if _is_async(url):
        asyncio.run(_execute_asynchronously(url, statement, parameters))
        return
    with create_engine(url).begin() as connection:
        connection.execute(statement, parameters)


def _is_async(url: str) -> bool:
    """An asyncpg url cannot build a plain engine, and no async SQLite driver is installed,
    so the url's own driver decides which engine runs the statement."""
    return make_url(url).get_dialect().is_async


async def _read_scalars_asynchronously(url: str, statement: TextClause) -> Sequence[Any]:
    async with _begin_asynchronously(url) as connection:
        return (await connection.execute(statement)).scalars().all()


async def _execute_asynchronously(
    url: str, statement: TextClause, parameters: Mapping[str, Any]
) -> None:
    async with _begin_asynchronously(url) as connection:
        await connection.execute(statement, parameters)


@asynccontextmanager
async def _begin_asynchronously(url: str) -> AsyncIterator[AsyncConnection]:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.begin() as connection:
            yield connection
    finally:
        await engine.dispose()
