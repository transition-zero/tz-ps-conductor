from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence

from sqlalchemy import Table, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from tz_ps_datawarehouse.adapters.outbound.postgresql._lineage import COMPONENTS, VALUES

logger = logging.getLogger(__name__)

ANALYZED_ROW_COUNT = 10_000
"""The rows a save inserts into a version table that make it analyze the table: a count, not
a share, because the planner puts a network it has not seen at about one row at any size."""

_VERSION_TABLES = (*COMPONENTS, *VALUES)

_READ_INSERTED_ROW_COUNTS = text(
    "SELECT relname, n_tup_ins FROM pg_stat_xact_user_tables "
    "WHERE relid = ANY(CAST(:tables AS regclass[]))"
)

_ANALYZE = "ANALYZE (SKIP_LOCKED) {tables}"


async def read_inserted_row_counts(connection: AsyncConnection) -> dict[str, int]:
    """The rows the server process inserted into each version table and has not reported yet,
    an earlier transaction's rows among them, so a save reads it at its start and its end."""
    preparer = connection.dialect.identifier_preparer
    tables = [preparer.format_table(table) for table in _VERSION_TABLES]
    found = await connection.execute(_READ_INSERTED_ROW_COUNTS, {"tables": tables})
    return {relname: count for relname, count in found}


def list_tables_to_analyze(at_start: Mapping[str, int], at_end: Mapping[str, int]) -> list[Table]:
    """The process reports no count while a transaction runs, so two reads in one transaction
    differ by the rows that transaction inserted."""
    return [
        table
        for table in _VERSION_TABLES
        if at_end.get(table.name, 0) - at_start.get(table.name, 0) >= ANALYZED_ROW_COUNT
    ]


async def update_statistics(engine: AsyncEngine, tables: Sequence[Table]) -> None:
    """Logs a failure and returns, because the save it follows has committed, and a retry
    would write a second version."""
    if not tables:
        return
    preparer = engine.dialect.identifier_preparer
    names = ", ".join(preparer.format_table(table) for table in tables)
    try:
        async with engine.connect() as connection:
            autocommit = await connection.execution_options(isolation_level="AUTOCOMMIT")
            await autocommit.exec_driver_sql(_ANALYZE.format(tables=names))
    except (SQLAlchemyError, TimeoutError) as failure:
        logger.warning("did not analyze %s after a save: %s", names, failure)
