"""The DuckDB connection a solver reads and writes a handover through."""

from __future__ import annotations

import duckdb
from tz_ps_duckdb_filesystem import StoredObjectFileSystem
from tz_ps_models import FailureReason
from tz_ps_ports import NetworkHandover, SolveError, SolveLimits


def open_connection(
    handover: NetworkHandover, limits: SolveLimits | None
) -> duckdb.DuckDBPyConnection:
    """One connection bound to one handover, so a statement names ``handover://series``
    rather than a key."""
    connection = duckdb.connect()
    try:
        _set_limits(connection, limits)
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
    except Exception:
        # The caller's `with` never engages if this raises, so nothing else would close it.
        connection.close()
        raise
    return connection


def _set_limits(connection: duckdb.DuckDBPyConnection, limits: SolveLimits | None) -> None:
    if limits is None:
        return
    limits.spill_directory.mkdir(parents=True, exist_ok=True)
    connection.execute(f"SET memory_limit={encode_sql_literal(f'{limits.memory_limit_bytes}B')}")
    connection.execute(
        f"SET temp_directory={encode_sql_literal(limits.spill_directory.as_posix())}"
    )


def build_out_of_memory_error(error: duckdb.OutOfMemoryException) -> SolveError:
    """DuckDB's error is not a ``MemoryError``, so without this a solve that ran out of
    memory in a query would report a solver error."""
    return SolveError(FailureReason.OUT_OF_MEMORY, f"DuckDB ran out of memory: {error}")


def encode_sql_literal(value: object) -> str:
    """A single quote in a path would otherwise close the literal and leave the rest of
    the path as SQL."""
    return "'" + str(value).replace("'", "''") + "'"
