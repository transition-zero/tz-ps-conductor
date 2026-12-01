"""The settings every DuckDB connection over a filesystem here must carry.

The caller owns its connection, so this answers the pairs rather than applying them, and
this package still declares no duckdb.
"""

from __future__ import annotations

from pathlib import Path

_UNORDERED_ROWS = ("preserve_insertion_order", "false")
"""Left at DuckDB's default, true, the parquet writer holds each finished row group until
its turn in the query's row order, and that buffer does not spill, so a wide machine
passes the memory limit on a write a narrow machine completes. The series patch's write
measured 1.5 GB for ten million values before it turned this off.

No reader of these objects takes a row's position: each one joins on the series identity
and puts every value at the place its timestep index names. A reader must not group the
whole object either, because off, this interleaves the series: see
``postgresql._crossings.STAGED_VALUE_BATCH``.
"""


def build_connection_settings(
    memory_limit_bytes: int, temp_directory: Path
) -> tuple[tuple[str, str], ...]:
    """Both memory settings together: with a limit and nowhere to spill, a query that
    passes the limit fails instead of writing to disk."""
    return (
        ("memory_limit", f"{memory_limit_bytes}B"),
        ("temp_directory", temp_directory.as_posix()),
        _UNORDERED_ROWS,
    )
