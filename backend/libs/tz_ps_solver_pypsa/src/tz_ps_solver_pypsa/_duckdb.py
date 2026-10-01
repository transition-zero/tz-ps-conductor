"""The DuckDB connection this solver reads and writes a handover through."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_duckdb_filesystem import StoredObjectFileSystem
from tz_ps_ports import NetworkHandover, SolveLimits

if TYPE_CHECKING:
    import duckdb


def open_connection(
    handover: NetworkHandover, limits: SolveLimits | None
) -> duckdb.DuckDBPyConnection:
    """One connection bound to one handover, so a statement names ``handover://series``
    rather than a key."""
    import duckdb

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


def encode_sql_literal(value: object) -> str:
    """A single quote in a path would otherwise close the literal and leave the rest of
    the path as SQL."""
    return "'" + str(value).replace("'", "''") + "'"
